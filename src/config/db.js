import mongoose from 'mongoose';
import { config } from './env.js';

// Connection lifecycle events for resilience and observability
mongoose.connection.on('connected', () => {
  console.log('[Database] MongoDB connection established successfully');
});

mongoose.connection.on('error', (err) => {
  console.error(`[Database Error] MongoDB connection error: ${err.message}`);
});

mongoose.connection.on('disconnected', () => {
  console.warn('[Database Warning] MongoDB connection lost');
});

mongoose.connection.on('reconnected', () => {
  console.log('[Database] MongoDB reconnected successfully');
});

export const connectDB = async () => {
  try {
    const conn = await mongoose.connect(config.mongodbUri, {
      serverSelectionTimeoutMS: 2500
    });
    console.log(`[Database] MongoDB connected: ${conn.connection.host}/${conn.connection.name}`);
    return conn;
  } catch (error) {
    console.error(`[Database Error] Error connecting to MongoDB: ${error.message}`);
    // Do not terminate the process so the server can still respond on /health with dbStatus: disconnected if the DB is not up yet
    return null;
  }
};

export const disconnectDB = async () => {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
    console.log('[Database] MongoDB connection closed');
  }
};

export const getDBStatus = () => {
  const states = {
    0: 'disconnected',
    1: 'connected',
    2: 'connecting',
    3: 'disconnecting'
  };
  return states[mongoose.connection.readyState] || 'unknown';
};

export const INITIAL_RECONNECT_DEFAULTS = {
  initialDelayMs: 5000,
  maxDelayMs: 30000,
  backoffFactor: 2,
  jitterFactor: 0.2
};

/**
 * Computes a bounded exponential backoff delay in milliseconds with optional symmetric jitter.
 * @param {number} attempt
 * @param {object} [options]
 * @returns {number}
 */
export const computeReconnectDelayMs = (
  attempt,
  {
    initialDelayMs = INITIAL_RECONNECT_DEFAULTS.initialDelayMs,
    maxDelayMs = INITIAL_RECONNECT_DEFAULTS.maxDelayMs,
    backoffFactor = INITIAL_RECONNECT_DEFAULTS.backoffFactor,
    jitterFactor = INITIAL_RECONNECT_DEFAULTS.jitterFactor,
    random = Math.random
  } = {}
) => {
  const safeAttempt = Math.max(1, Number(attempt) || 1);
  const baseDelay = Math.min(maxDelayMs, initialDelayMs * Math.pow(backoffFactor, safeAttempt - 1));
  const spread = baseDelay * jitterFactor;
  const delta = spread > 0 ? (random() * 2 - 1) * spread : 0;
  return Math.max(1, Math.min(maxDelayMs, Math.round(baseDelay + delta)));
};

/**
 * Creates a single-flight background reconnect scheduler for initial MongoDB boot recovery.
 * Keeps `connectDB()` side-effect free for direct callers while allowing `startServer()`
 * to recover automatically once MongoDB or Replica Set `rs0` becomes ready.
 * @param {object} [options]
 * @returns {{ start: () => void, stop: () => Promise<void>, isRunning: () => boolean }}
 */
export const createDBReconnectManager = ({
  connect = connectDB,
  initialDelayMs = INITIAL_RECONNECT_DEFAULTS.initialDelayMs,
  maxDelayMs = INITIAL_RECONNECT_DEFAULTS.maxDelayMs,
  backoffFactor = INITIAL_RECONNECT_DEFAULTS.backoffFactor,
  jitterFactor = INITIAL_RECONNECT_DEFAULTS.jitterFactor,
  random = Math.random,
  isConnected = () => mongoose.connection.readyState === 1,
  connectionEvents = mongoose.connection
} = {}) => {
  let timerId = null;
  let active = false;
  let disposed = false;
  let attempt = 0;
  let inFlightPromise = null;

  const stopScheduling = () => {
    active = false;
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
    connectionEvents?.off?.('connected', onExternalConnected);
  };

  function onExternalConnected() {
    stopScheduling();
  }

  const scheduleNext = () => {
    if (disposed || !active || isConnected()) {
      stopScheduling();
      return;
    }

    attempt += 1;
    const delayMs = computeReconnectDelayMs(attempt, {
      initialDelayMs,
      maxDelayMs,
      backoffFactor,
      jitterFactor,
      random
    });

    console.warn(
      `[Database] Scheduling initial MongoDB reconnect attempt #${attempt} in ${delayMs}ms...`
    );

    timerId = setTimeout(() => {
      timerId = null;
      void runAttempt();
    }, delayMs);
    timerId.unref?.();
  };

  const runAttempt = async () => {
    if (disposed || isConnected()) {
      stopScheduling();
      return null;
    }

    inFlightPromise = (async () => {
      try {
        const conn = await connect();
        if (disposed) {
          return conn;
        }
        if (conn || isConnected()) {
          console.log(`[Database] Initial MongoDB reconnection succeeded on attempt #${attempt}`);
          stopScheduling();
          return conn;
        }
        scheduleNext();
        return null;
      } catch (error) {
        console.error(
          `[Database Error] Initial reconnect attempt #${attempt} failed: ${error.message}`
        );
        if (!disposed) {
          scheduleNext();
        }
        return null;
      } finally {
        inFlightPromise = null;
      }
    })();

    return inFlightPromise;
  };

  const start = () => {
    if (disposed || active || timerId !== null || inFlightPromise !== null || isConnected()) {
      return;
    }
    active = true;
    connectionEvents?.once?.('connected', onExternalConnected);
    scheduleNext();
  };

  const stop = async () => {
    disposed = true;
    stopScheduling();
    if (inFlightPromise) {
      await inFlightPromise;
    }
  };

  return {
    start,
    stop,
    isRunning: () => active && !disposed
  };
};
