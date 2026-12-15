import path from 'path';
import { fileURLToPath } from 'url';
import app from './app.js';
import { config } from './config/env.js';
import { connectDB, disconnectDB, createDBReconnectManager } from './config/db.js';
import { flushPendingNotifications } from './modules/notifications/notification.service.js';

export const createShutdownHandler = ({
  server,
  closeDB = disconnectDB,
  stopDBRetry = async () => {},
  flushNotifications = flushPendingNotifications,
  exit = (code) => process.exit(code)
}) => {
  let isShuttingDown = false;

  return async (signal) => {
    if (isShuttingDown) {
      return;
    }
    isShuttingDown = true;

    console.log(`\n[Server] Signal received (${signal}). Gracefully shutting down server...`);

    try {
      server.closeIdleConnections?.();

      await new Promise((resolve, reject) => {
        server.close((err) => {
          if (err) return reject(err);
          resolve();
        });
      });

      // Stop background initial reconnect attempts and settle any in-flight push dispatches before closing Mongoose
      await stopDBRetry();
      await flushNotifications();
      await closeDB();
      console.log('[Server] Connections closed. Process terminated.');
      exit(0);
    } catch (error) {
      console.error(`[Server Error] Error during graceful shutdown: ${error.message}`);
      exit(1);
    }
  };
};

/**
 * Resolves the TCP port for the HTTP server, prioritizing an explicit argument,
 * then dynamic `process.env.PORT`, and finally the Zod-validated config fallback.
 * @param {number | undefined} explicitPort
 * @returns {number}
 */
const resolveServerPort = (explicitPort) => {
  if (explicitPort !== undefined) {
    return explicitPort;
  }

  if (process.env.PORT !== undefined && process.env.PORT !== '') {
    const envPort = Number(process.env.PORT);
    if (Number.isInteger(envPort) && envPort >= 0 && envPort <= 65535) {
      return envPort;
    }
  }

  return config.port;
};

/**
 * Resolves the network interface host for binding Express (defaults to `0.0.0.0` for AWS EC2/ALB).
 * @param {string | undefined} explicitHost
 * @returns {string}
 */
const resolveServerHost = (explicitHost) => {
  if (explicitHost !== undefined) {
    return explicitHost;
  }

  const envHost = process.env.HOST?.trim();
  if (envHost) {
    return envHost;
  }

  return config.host ?? '0.0.0.0';
};

export const startServer = async ({ port, host, registerSignalHandlers = true, dbRetry } = {}) => {
  const targetPort = resolveServerPort(port);
  const targetHost = resolveServerHost(host);

  // Initialize database connection; schedule bounded background retries if DB is not ready yet
  const initialDbConn = await connectDB();
  const dbReconnectManager = initialDbConn ? null : createDBReconnectManager(dbRetry);
  const stopDBRetry = () => (dbReconnectManager ? dbReconnectManager.stop() : Promise.resolve());

  let server;
  let shutdown;
  let onSigInt;
  let onSigTerm;

  await new Promise((resolve, reject) => {
    const onListenError = (err) => {
      reject(err);
    };

    server = app.listen(targetPort, targetHost, () => {
      server.off('error', onListenError);

      shutdown = createShutdownHandler({ server, stopDBRetry });
      onSigInt = () => shutdown('SIGINT');
      onSigTerm = () => shutdown('SIGTERM');

      if (registerSignalHandlers) {
        process.on('SIGINT', onSigInt);
        process.on('SIGTERM', onSigTerm);
      }

      server.once('close', () => {
        void stopDBRetry();
      });

      // Start background DB reconnect loop only after the HTTP server is bound successfully
      dbReconnectManager?.start();

      const boundAddress = server.address();
      const activePort =
        typeof boundAddress === 'object' && boundAddress ? boundAddress.port : targetPort;
      const activeHost =
        typeof boundAddress === 'object' && boundAddress ? boundAddress.address : targetHost;
      const displayHost =
        activeHost === '0.0.0.0' || activeHost === '::' ? 'localhost' : activeHost;

      console.log(`===============================================`);
      console.log(`  Clinica Vitalis API started successfully`);
      console.log(`  Host: ${activeHost}`);
      console.log(`  Port: ${activePort}`);
      console.log(`  Environment: ${config.nodeEnv}`);
      console.log(`  Base API: http://${displayHost}:${activePort}/api/v1`);
      console.log(`  Health Probe: http://${displayHost}:${activePort}/health`);
      console.log(`  Swagger UI: http://${displayHost}:${activePort}/api/docs`);
      console.log(`===============================================`);
      resolve(server);
    });

    // Keep-alive sockets must outlive AWS ALB's default 60s idle timeout to prevent 502 race conditions
    server.keepAliveTimeout = 65000;
    server.headersTimeout = 66000;

    server.once('error', onListenError);
  });

  const removeSignalHandlers = () => {
    process.off('SIGINT', onSigInt);
    process.off('SIGTERM', onSigTerm);
  };

  return { server, shutdown, removeSignalHandlers, stopDBRetry };
};

const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  startServer();
}
