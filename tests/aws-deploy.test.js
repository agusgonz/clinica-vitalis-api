import fs from 'fs';
import { EventEmitter } from 'events';
import http from 'http';
import net from 'net';
import path from 'path';
import { spawn } from 'child_process';
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import request from 'supertest';
import { jest } from '@jest/globals';
import app from '../src/app.js';
import {
  config,
  isValidIpOrCidr,
  parseTrustProxy,
  parseCorsOriginList,
  validateEnv
} from '../src/config/env.js';
import { parseCorsOrigins } from '../src/config/cors.js';
import {
  INITIAL_RECONNECT_DEFAULTS,
  computeReconnectDelayMs,
  connectDB,
  createDBReconnectManager,
  disconnectDB,
  getDBStatus
} from '../src/config/db.js';
import { startServer } from '../src/server.js';
import { extractMongoDatabaseName } from './setup/env.setup.js';

const ROOT_DIR = path.resolve(new URL('.', import.meta.url).pathname, '..');
const SERVER_ENTRY = path.join(ROOT_DIR, 'src', 'server.js');
const ENV_EXAMPLE_PATH = path.join(ROOT_DIR, '.env.example');

const allocateEphemeralPort = (host = '127.0.0.1') =>
  new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, host, () => {
      const addr = srv.address();
      srv.close((closeErr) => {
        if (closeErr) return reject(closeErr);
        resolve(addr.port);
      });
    });
  });

const withIsolatedEnv = async (envOverrides, callback) => {
  const keys = Object.keys(envOverrides);
  const snapshot = Object.fromEntries(
    keys.map((key) => [
      key,
      {
        existed: Object.prototype.hasOwnProperty.call(process.env, key),
        value: process.env[key]
      }
    ])
  );

  try {
    for (const [key, value] of Object.entries(envOverrides)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    jest.resetModules();
    return await callback();
  } finally {
    for (const key of keys) {
      if (snapshot[key].existed) {
        process.env[key] = snapshot[key].value;
      } else {
        delete process.env[key];
      }
    }
    jest.resetModules();
  }
};

const runHttpRequestOnRealApp = async (realApp, requestPath = '/health', headers = {}) => {
  let resolvedProxyContext = null;
  const server = http.createServer((req, res) => {
    res.on('finish', () => {
      resolvedProxyContext = {
        ip: req.ip,
        ips: req.ips,
        protocol: req.protocol,
        secure: req.secure
      };
    });
    realApp(req, res);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  try {
    const { port } = server.address();
    const res = await fetch(`http://127.0.0.1:${port}${requestPath}`, { headers });
    const body = await res.json().catch(() => null);
    return { status: res.status, headers: res.headers, body, proxy: resolvedProxyContext };
  } finally {
    server.closeIdleConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
};

const parseMongoTarget = (uri) => {
  const withoutScheme = String(uri || '').replace(/^mongodb(?:\+srv)?:\/\//, '');
  const withoutAuth = withoutScheme.includes('@') ? withoutScheme.split('@').pop() : withoutScheme;
  const hostList = withoutAuth.split('/')[0].split('?')[0];
  const primaryHostPort = hostList.split(',')[0].trim();
  const [hostPart, portPart] = primaryHostPort.split(':');
  return {
    host: hostPart || '127.0.0.1',
    port: Number(portPart) || 27017
  };
};

const buildProxiedMongoUri = (originalUri, proxyPort) => {
  const dbName = extractMongoDatabaseName(originalUri) || 'clinica_vitalis_test';
  const withoutScheme = String(originalUri || '').replace(/^mongodb(?:\+srv)?:\/\//, '');
  const authPrefix = withoutScheme.includes('@') ? `${withoutScheme.split('@')[0]}@` : '';
  return `mongodb://${authPrefix}127.0.0.1:${proxyPort}/${dbName}?directConnection=true&serverSelectionTimeoutMS=250`;
};

const isTcpPortReachable = (port = 27017, host = '127.0.0.1', timeoutMs = 400) =>
  new Promise((resolve) => {
    const socket = net.createConnection({ port, host });
    let settled = false;
    const finish = (reachable) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(reachable);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });

const createMongoTcpProxy = ({ listenPort, targetHost = '127.0.0.1', targetPort = 27017 }) => {
  const activeSockets = new Set();

  const server = net.createServer((clientSocket) => {
    const upstreamSocket = net.createConnection({ host: targetHost, port: targetPort });
    activeSockets.add(clientSocket);
    activeSockets.add(upstreamSocket);

    const teardownPair = () => {
      activeSockets.delete(clientSocket);
      activeSockets.delete(upstreamSocket);
      if (!clientSocket.destroyed) clientSocket.destroy();
      if (!upstreamSocket.destroyed) upstreamSocket.destroy();
    };

    clientSocket.pipe(upstreamSocket);
    upstreamSocket.pipe(clientSocket);

    clientSocket.on('error', teardownPair);
    upstreamSocket.on('error', teardownPair);
    clientSocket.on('close', teardownPair);
    upstreamSocket.on('close', teardownPair);
  });

  const start = () =>
    new Promise((resolve, reject) => {
      const onError = (err) => reject(err);
      server.once('error', onError);
      server.listen(listenPort, '127.0.0.1', () => {
        server.off('error', onError);
        resolve(server.address().port);
      });
    });

  const stop = () =>
    new Promise((resolve) => {
      for (const sock of activeSockets) {
        if (!sock.destroyed) sock.destroy();
      }
      activeSockets.clear();
      if (!server.listening) return resolve();
      server.close(() => resolve());
    });

  return { server, start, stop };
};

const waitForCondition = async (fn, { timeoutMs = 12000, intervalMs = 100 } = {}) => {
  const deadline = Date.now() + timeoutMs;
  let lastValue;
  while (Date.now() < deadline) {
    lastValue = await fn();
    if (lastValue) return lastValue;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(
    `Condition not met within ${timeoutMs}ms (last value: ${JSON.stringify(lastValue)})`
  );
};

const spawnServerProcess = (envOverrides, onReady, timeoutMs = 12000) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SERVER_ENTRY], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        ...envOverrides
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';
    let readyHandled = false;
    let readyResult = null;

    const timeout = setTimeout(() => {
      child.kill('SIGKILL');
      reject(
        new Error(
          `Timeout waiting for spawned server process.\nstdout:\n${stdout}\nstderr:\n${stderr}`
        )
      );
    }, timeoutMs);

    child.stdout.on('data', async (chunk) => {
      stdout += chunk.toString();
      if (onReady && !readyHandled && stdout.includes('Swagger UI:')) {
        readyHandled = true;
        try {
          const portMatch = stdout.match(/Port:\s+(\d+)/);
          const boundPort = Number(portMatch?.[1]);
          readyResult = await onReady(boundPort);
          child.kill('SIGTERM');
        } catch (err) {
          clearTimeout(timeout);
          child.kill('SIGKILL');
          reject(err);
        }
      }
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    child.on('error', (err) => {
      clearTimeout(timeout);
      reject(err);
    });

    child.on('close', (code) => {
      clearTimeout(timeout);
      resolve({ code, stdout, stderr, readyResult });
    });
  });

describe('Test Suite: AWS EC2 Deployment Readiness', () => {
  describe('1. Environment validation with Zod for HOST, PORT, TRUST_PROXY and CORS_ORIGIN', () => {
    describe('isValidIpOrCidr', () => {
      it('must accept valid IPv4, IPv6, and CIDR ranges', () => {
        expect(isValidIpOrCidr('10.0.0.1')).toBe(true);
        expect(isValidIpOrCidr('::1')).toBe(true);
        expect(isValidIpOrCidr('10.0.0.0/8')).toBe(true);
        expect(isValidIpOrCidr('192.168.1.1/32')).toBe(true);
        expect(isValidIpOrCidr('0.0.0.0/0')).toBe(true);
        expect(isValidIpOrCidr('fc00::/7')).toBe(true);
        expect(isValidIpOrCidr('fe80::/128')).toBe(true);
      });

      it('must reject non-strings, malformed IPs, multiple slashes, and out-of-range CIDR masks', () => {
        expect(isValidIpOrCidr('')).toBe(false);
        expect(isValidIpOrCidr(123)).toBe(false);
        expect(isValidIpOrCidr('not-an-ip')).toBe(false);
        expect(isValidIpOrCidr('10.0.0.0/8/1')).toBe(false);
        expect(isValidIpOrCidr('invalid/24')).toBe(false);
        expect(isValidIpOrCidr('10.0.0.0/abc')).toBe(false);
        expect(isValidIpOrCidr('10.0.0.0/-1')).toBe(false);
        expect(isValidIpOrCidr('10.0.0.0/33')).toBe(false);
        expect(isValidIpOrCidr('fc00::/129')).toBe(false);
      });
    });

    describe('parseTrustProxy', () => {
      it('must support empty defaults, booleans, non-negative hop counts, Express presets, and IP/CIDR lists', () => {
        expect(parseTrustProxy(undefined)).toBe(false);
        expect(parseTrustProxy(null)).toBe(false);
        expect(parseTrustProxy('')).toBe(false);
        expect(parseTrustProxy('   ')).toBe(false);

        expect(parseTrustProxy(true)).toBe(true);
        expect(parseTrustProxy(false)).toBe(false);
        expect(parseTrustProxy('TRUE')).toBe(true);
        expect(parseTrustProxy('False')).toBe(false);

        expect(parseTrustProxy(0)).toBe(0);
        expect(parseTrustProxy(1)).toBe(1);
        expect(parseTrustProxy('0')).toBe(0);
        expect(parseTrustProxy('1')).toBe(1);
        expect(parseTrustProxy('2')).toBe(2);

        expect(parseTrustProxy('loopback')).toBe('loopback');
        expect(parseTrustProxy('LOOPBACK, LinkLocal, uniqueLocal')).toBe(
          'loopback,linklocal,uniquelocal'
        );
        expect(parseTrustProxy('10.0.0.0/8, 127.0.0.1')).toBe('10.0.0.0/8,127.0.0.1');
        expect(parseTrustProxy('LOOPBACK, 10.0.0.0/8')).toBe('loopback,10.0.0.0/8');
      });

      it('must reject negative numbers, unsupported types, empty list entries, and invalid values', () => {
        expect(() => parseTrustProxy(-1)).toThrow('non-negative integer');
        expect(() => parseTrustProxy(1.5)).toThrow('non-negative integer');
        expect(() => parseTrustProxy(NaN)).toThrow('non-negative integer');
        expect(() => parseTrustProxy({})).toThrow('boolean, non-negative integer, preset');
        expect(() => parseTrustProxy('10.0.0.1, ')).toThrow('must not contain empty entries');
        expect(() => parseTrustProxy('invalid')).toThrow('Invalid TRUST_PROXY value');
        expect(() => parseTrustProxy('10.0.0.1/99')).toThrow('Invalid TRUST_PROXY value');
      });
    });

    describe('parseCorsOriginList', () => {
      it('must support wildcard defaults and normalize trimmed deduplicated HTTP/HTTPS origin lists', () => {
        expect(parseCorsOriginList(undefined)).toEqual(['*']);
        expect(parseCorsOriginList(null)).toEqual(['*']);
        expect(parseCorsOriginList('')).toEqual(['*']);
        expect(parseCorsOriginList('   ')).toEqual(['*']);
        expect(parseCorsOriginList('*')).toEqual(['*']);

        expect(
          parseCorsOriginList(
            'https://app.vitalis.com/, https://admin.vitalis.com:8443 , https://app.vitalis.com'
          )
        ).toEqual(['https://app.vitalis.com', 'https://admin.vitalis.com:8443']);
      });

      it('must reject non-strings, empty segments, mixed wildcard, malformed URLs, non-HTTP protocols, and non-bare origins', () => {
        expect(() => parseCorsOriginList(123)).toThrow('comma-separated list');
        expect(() => parseCorsOriginList('https://a.com, ')).toThrow(
          'must not contain empty entries'
        );
        expect(() => parseCorsOriginList('*, https://a.com')).toThrow('cannot mix wildcard "*"');
        expect(() => parseCorsOriginList('not-a-url')).toThrow('Invalid CORS_ORIGIN entry');
        expect(() => parseCorsOriginList('ftp://files.vitalis.com')).toThrow('Only http and https');
        expect(() => parseCorsOriginList('https://a.com/path')).toThrow('bare origin');
        expect(() => parseCorsOriginList('https://a.com?q=1')).toThrow('bare origin');
        expect(() => parseCorsOriginList('https://a.com#section')).toThrow('bare origin');
        expect(() => parseCorsOriginList('https://user:pass@a.com')).toThrow('bare origin');
      });
    });

    describe('validateEnv schema & fail-fast startup', () => {
      it('must apply default HOST, PORT, TRUST_PROXY and CORS_ORIGIN values for local and blank inputs', () => {
        const defaultsResult = validateEnv({});
        expect(defaultsResult.success).toBe(true);
        expect(defaultsResult.data).toMatchObject({
          HOST: '0.0.0.0',
          PORT: 3000,
          TRUST_PROXY: false,
          CORS_ORIGIN: ['*']
        });

        const blankResult = validateEnv({
          HOST: '   ',
          PORT: '',
          TRUST_PROXY: '',
          CORS_ORIGIN: '   '
        });
        expect(blankResult.success).toBe(true);
        expect(blankResult.data).toMatchObject({
          HOST: '0.0.0.0',
          PORT: 3000,
          TRUST_PROXY: false,
          CORS_ORIGIN: ['*']
        });
      });

      it('must accept explicit AWS EC2 production configuration parameters including Replica Set rs0 URI', () => {
        const replicaSetUri =
          'mongodb://10.0.10.10:27017,10.0.20.10:27017/clinica_vitalis?replicaSet=rs0';
        const result = validateEnv({
          HOST: ' 0.0.0.0 ',
          PORT: '3000',
          NODE_ENV: 'production',
          TRUST_PROXY: '1',
          MONGODB_URI: replicaSetUri,
          CORS_ORIGIN: 'https://app.vitalis.com/, https://admin.vitalis.com',
          JWT_ACCESS_SECRET: 'prod_access_secret_at_least_32_characters_long_a',
          JWT_REFRESH_SECRET: 'prod_refresh_secret_at_least_32_characters_long_b'
        });

        expect(result.success).toBe(true);
        expect(result.data).toMatchObject({
          HOST: '0.0.0.0',
          PORT: 3000,
          NODE_ENV: 'production',
          TRUST_PROXY: 1,
          MONGODB_URI: replicaSetUri,
          CORS_ORIGIN: ['https://app.vitalis.com', 'https://admin.vitalis.com']
        });

        const ephemeralPortResult = validateEnv({ PORT: '0' });
        expect(ephemeralPortResult.success).toBe(true);
        expect(ephemeralPortResult.data.PORT).toBe(0);

        const numericPortResult = validateEnv({ PORT: 4000 });
        expect(numericPortResult.success).toBe(true);
        expect(numericPortResult.data.PORT).toBe(4000);
      });

      it('must reject missing, weak, default, or identical JWT secrets when NODE_ENV=production', () => {
        expect(validateEnv({ NODE_ENV: 'production' }).success).toBe(false);
        expect(
          validateEnv({
            NODE_ENV: 'production',
            JWT_ACCESS_SECRET: 'short_secret',
            JWT_REFRESH_SECRET: 'prod_refresh_secret_at_least_32_characters_long_b'
          }).success
        ).toBe(false);
        expect(
          validateEnv({
            NODE_ENV: 'production',
            JWT_ACCESS_SECRET: 'vitalis_dev_access_secret_key_2026',
            JWT_REFRESH_SECRET: 'prod_refresh_secret_at_least_32_characters_long_b'
          }).success
        ).toBe(false);
        expect(
          validateEnv({
            NODE_ENV: 'production',
            JWT_ACCESS_SECRET: 'identical_prod_secret_at_least_32_characters_long',
            JWT_REFRESH_SECRET: 'identical_prod_secret_at_least_32_characters_long'
          }).success
        ).toBe(false);
      });

      it('extractMongoDatabaseName must parse single-host, SRV, and multi-seed Replica Set rs0 URIs cleanly', () => {
        expect(extractMongoDatabaseName('mongodb://localhost:27017/clinica_vitalis_test')).toBe(
          'clinica_vitalis_test'
        );
        expect(
          extractMongoDatabaseName(
            'mongodb://10.0.10.10:27017,10.0.20.10:27017/clinica_vitalis_test?replicaSet=rs0'
          )
        ).toBe('clinica_vitalis_test');
        expect(
          extractMongoDatabaseName(
            'mongodb://user:pass@10.0.10.10:27017,10.0.20.10:27017/clinica_vitalis?replicaSet=rs0&authSource=admin'
          )
        ).toBe('clinica_vitalis');
        expect(
          extractMongoDatabaseName(
            'mongodb+srv://cluster.example.net/clinica_vitalis_test?retryWrites=true'
          )
        ).toBe('clinica_vitalis_test');
        expect(extractMongoDatabaseName('mongodb://localhost:27017?replicaSet=rs0')).toBe('');
        expect(extractMongoDatabaseName('')).toBe('');
        expect(extractMongoDatabaseName(null)).toBe('');
      });

      it('must reject invalid HOST, PORT, TRUST_PROXY, and CORS_ORIGIN entries cleanly', () => {
        expect(validateEnv({ HOST: 123 }).success).toBe(false);
        expect(validateEnv({ HOST: 'bad host' }).success).toBe(false);

        expect(validateEnv({ PORT: '-1' }).success).toBe(false);
        expect(validateEnv({ PORT: '65536' }).success).toBe(false);
        expect(validateEnv({ PORT: 'abc' }).success).toBe(false);
        expect(validateEnv({ PORT: '3000.5' }).success).toBe(false);
        expect(validateEnv({ PORT: true }).success).toBe(false);

        expect(validateEnv({ TRUST_PROXY: 'invalid' }).success).toBe(false);
        expect(validateEnv({ TRUST_PROXY: '10.0.0.1/99' }).success).toBe(false);

        expect(validateEnv({ CORS_ORIGIN: 'not-a-url' }).success).toBe(false);
        expect(validateEnv({ CORS_ORIGIN: '*,https://a.com' }).success).toBe(false);
        expect(validateEnv({ CORS_ORIGIN: 'https://a.com/path' }).success).toBe(false);
      });

      it('.env.example template must remain valid under dotenv.parse and strict validateEnv schema', () => {
        const rawTemplate = fs.readFileSync(ENV_EXAMPLE_PATH, 'utf-8');
        const parsedTemplate = dotenv.parse(rawTemplate);
        const result = validateEnv(parsedTemplate);

        expect(result.success).toBe(true);
        expect(result.data).toMatchObject({
          HOST: '0.0.0.0',
          PORT: 3000,
          NODE_ENV: 'development',
          TRUST_PROXY: false,
          CORS_ORIGIN: ['*']
        });
      });

      it('must fail fast with exit code 1 when started with an invalid environment variable', async () => {
        const cases = await Promise.all([
          spawnServerProcess({ PORT: '65536' }),
          spawnServerProcess({ TRUST_PROXY: 'invalid-proxy' }),
          spawnServerProcess({ HOST: 'bad host' }),
          spawnServerProcess({ CORS_ORIGIN: 'not-a-url' })
        ]);

        for (const result of cases) {
          expect(result.code).toBe(1);
          expect(result.stderr).toContain('[Config Error] Invalid environment variables:');
        }
      });
    });
  });

  describe('2. Express trust proxy configuration and X-Forwarded-* resolution on real createApp()', () => {
    it('exported app trust proxy setting must match Zod-validated config.trustProxy', () => {
      expect(app.get('trust proxy')).toBe(config.trustProxy);
    });

    it('reloaded env and createApp() with ALB variables (TRUST_PROXY=1) must resolve real client IP and HTTPS protocol over HTTP', async () => {
      await withIsolatedEnv(
        {
          HOST: '127.0.0.1',
          PORT: '4500',
          TRUST_PROXY: '1',
          CORS_ORIGIN: 'https://app.vitalis.com/, https://admin.vitalis.com'
        },
        async () => {
          const isolatedEnvModule = await import('../src/config/env.js');
          const isolatedAppModule = await import('../src/app.js');

          expect(isolatedEnvModule.config).toMatchObject({
            host: '127.0.0.1',
            port: 4500,
            trustProxy: 1,
            corsOrigin: 'https://app.vitalis.com,https://admin.vitalis.com',
            corsOrigins: ['https://app.vitalis.com', 'https://admin.vitalis.com']
          });

          const proxiedApp = isolatedAppModule.createApp();
          expect(proxiedApp.get('trust proxy')).toBe(1);

          const directAlbRes = await runHttpRequestOnRealApp(proxiedApp, '/health', {
            Origin: 'https://app.vitalis.com',
            'X-Forwarded-For': '198.51.100.24',
            'X-Forwarded-Proto': 'https',
            'X-Forwarded-Port': '443'
          });

          expect(directAlbRes.status).toBe(200);
          expect(directAlbRes.headers.get('access-control-allow-origin')).toBe(
            'https://app.vitalis.com'
          );
          expect(directAlbRes.proxy).toEqual({
            ip: '198.51.100.24',
            ips: ['198.51.100.24'],
            protocol: 'https',
            secure: true
          });

          // With trust proxy = 1 (direct ALB without Nginx), only the rightmost proxy hop is trusted
          const multiHopRes = await runHttpRequestOnRealApp(proxiedApp, '/health', {
            'X-Forwarded-For': '203.0.113.50, 10.0.1.15',
            'X-Forwarded-Proto': 'https'
          });
          expect(multiHopRes.proxy.ip).toBe('10.0.1.15');
        }
      );
    });

    it('real createApp() with TRUST_PROXY=2 must resolve original client IP behind two proxy hops', async () => {
      await withIsolatedEnv({ TRUST_PROXY: '2', CORS_ORIGIN: '*' }, async () => {
        const { createApp: createProxiedApp } = await import('../src/app.js');
        const twoHopApp = createProxiedApp();
        expect(twoHopApp.get('trust proxy')).toBe(2);

        const twoHopRes = await runHttpRequestOnRealApp(twoHopApp, '/health', {
          'X-Forwarded-For': '203.0.113.50, 10.0.1.15',
          'X-Forwarded-Proto': 'https'
        });

        expect(twoHopRes.status).toBe(200);
        expect(twoHopRes.proxy).toEqual({
          ip: '203.0.113.50',
          ips: ['203.0.113.50', '10.0.1.15'],
          protocol: 'https',
          secure: true
        });
      });
    });

    it('real createApp() must ignore spoofed X-Forwarded-* when TRUST_PROXY=false/0 or outside ALB subnet CIDRs, and trust loopback preset', async () => {
      for (const rawValue of ['false', '0']) {
        await withIsolatedEnv({ TRUST_PROXY: rawValue, CORS_ORIGIN: '*' }, async () => {
          const { createApp: createDisabledApp } = await import('../src/app.js');
          const res = await runHttpRequestOnRealApp(createDisabledApp(), '/health', {
            'X-Forwarded-For': '203.0.113.50, 10.0.1.15',
            'X-Forwarded-Proto': 'https'
          });

          expect(res.status).toBe(200);
          expect(res.proxy.ip).not.toBe('203.0.113.50');
          expect(res.proxy.ips).toEqual([]);
          expect(res.proxy.protocol).toBe('http');
          expect(res.proxy.secure).toBe(false);
        });
      }

      // Anti-spoofing with ALB public subnet CIDRs (10.0.1.0/24, 10.0.2.0/24)
      await withIsolatedEnv(
        { TRUST_PROXY: '10.0.1.0/24,10.0.2.0/24', CORS_ORIGIN: '*' },
        async () => {
          const { createApp: createCidrApp } = await import('../src/app.js');
          const cidrApp = createCidrApp();
          expect(cidrApp.get('trust proxy')).toBe('10.0.1.0/24,10.0.2.0/24');

          // Request comes over loopback (127.0.0.1), outside ALB subnets => forged headers must be ignored
          const spoofRes = await runHttpRequestOnRealApp(cidrApp, '/health', {
            'X-Forwarded-For': '203.0.113.50',
            'X-Forwarded-Proto': 'https'
          });

          expect(spoofRes.status).toBe(200);
          expect(spoofRes.proxy.ip).not.toBe('203.0.113.50');
          expect(spoofRes.proxy.ips).toEqual([]);
          expect(spoofRes.proxy.protocol).toBe('http');
          expect(spoofRes.proxy.secure).toBe(false);
        }
      );

      await withIsolatedEnv({ TRUST_PROXY: 'loopback', CORS_ORIGIN: '*' }, async () => {
        const { createApp: createLoopbackApp } = await import('../src/app.js');
        const loopbackRes = await runHttpRequestOnRealApp(createLoopbackApp(), '/health', {
          'X-Forwarded-For': '203.0.113.50',
          'X-Forwarded-Proto': 'https'
        });

        expect(loopbackRes.status).toBe(200);
        expect(loopbackRes.proxy).toEqual({
          ip: '203.0.113.50',
          ips: ['203.0.113.50'],
          protocol: 'https',
          secure: true
        });
      });
    });
  });

  describe('3. Multi-origin CORS policy and 403 rejection', () => {
    const originalCorsOrigin = config.corsOrigin;

    afterEach(() => {
      config.corsOrigin = originalCorsOrigin;
    });

    it('parseCorsOrigins must normalize strings, arrays, spaces, trailing slashes, and duplicates', () => {
      expect(parseCorsOrigins(undefined)).toEqual([]);
      expect(parseCorsOrigins(null)).toEqual([]);
      expect(
        parseCorsOrigins(
          ' https://app.vitalis.com/ , https://admin.vitalis.com , https://app.vitalis.com/ , '
        )
      ).toEqual(['https://app.vitalis.com', 'https://admin.vitalis.com']);
      expect(
        parseCorsOrigins([
          ' https://app.vitalis.com/ ',
          'https://admin.vitalis.com',
          '',
          null,
          'https://app.vitalis.com'
        ])
      ).toEqual(['https://app.vitalis.com', 'https://admin.vitalis.com']);
      expect(parseCorsOrigins('*')).toEqual(['*']);
    });

    it('must allow requests from any configured origin in comma-separated CORS_ORIGIN and allow CORS preflight', async () => {
      config.corsOrigin = 'https://app.vitalis.com, https://admin.vitalis.com/';

      const firstOriginRes = await request(app)
        .get('/health')
        .set('Origin', 'https://app.vitalis.com');
      expect(firstOriginRes.status).toBe(200);
      expect(firstOriginRes.headers['access-control-allow-origin']).toBe('https://app.vitalis.com');
      expect(firstOriginRes.headers['access-control-allow-credentials']).toBe('true');

      const secondOriginRes = await request(app)
        .get('/health')
        .set('Origin', 'https://admin.vitalis.com');
      expect(secondOriginRes.status).toBe(200);
      expect(secondOriginRes.headers['access-control-allow-origin']).toBe(
        'https://admin.vitalis.com'
      );

      const preflightRes = await request(app)
        .options('/health')
        .set('Origin', 'https://admin.vitalis.com')
        .set('Access-Control-Request-Method', 'GET');
      expect(preflightRes.status).toBe(204);
      expect(preflightRes.headers['access-control-allow-origin']).toBe('https://admin.vitalis.com');
    });

    it('must reject unauthorized origins on /health and /api/v1/health with HTTP 403 ApiError without unhandled error logs', async () => {
      config.corsOrigin = 'https://app.vitalis.com,https://admin.vitalis.com';
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

      try {
        for (const targetPath of ['/health', '/api/v1/health']) {
          const blockedRes = await request(app)
            .get(targetPath)
            .set('Origin', 'https://evil.example.com');

          expect(blockedRes.status).toBe(403);
          expect(blockedRes.body).toMatchObject({
            status: 'fail',
            statusCode: 403,
            message: 'Origin https://evil.example.com not allowed by CORS policy'
          });
          expect(blockedRes.headers['access-control-allow-origin']).toBeUndefined();
        }

        const errorLogs = errorSpy.mock.calls.map((args) => args.join(' ')).join('\n');
        expect(errorLogs).not.toContain('[Unhandled Error]');

        const allowedV1Res = await request(app)
          .get('/api/v1/health')
          .set('Origin', 'https://app.vitalis.com');
        expect(allowedV1Res.status).toBe(200);
        expect(allowedV1Res.headers['access-control-allow-origin']).toBe('https://app.vitalis.com');
      } finally {
        errorSpy.mockRestore();
      }
    });

    it('must allow requests without an Origin header (mobile clients, curl, AWS ALB probes) even when CORS_ORIGIN is restricted', async () => {
      config.corsOrigin = 'https://app.vitalis.com';

      const res = await request(app).get('/health');
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
      expect(res.body.data.status).toBe('ok');
    });

    it('must allow any Origin when CORS_ORIGIN=* and reflect the requesting origin cleanly with credentials', async () => {
      config.corsOrigin = '*';

      const res = await request(app).get('/health').set('Origin', 'https://preview.example.com');

      expect(res.status).toBe(200);
      expect(res.headers['access-control-allow-origin']).toBe('https://preview.example.com');
      expect(res.headers['access-control-allow-credentials']).toBe('true');

      const secondRes = await request(app)
        .get('/health')
        .set('Origin', 'https://another-client.example.org');
      expect(secondRes.status).toBe(200);
      expect(secondRes.headers['access-control-allow-origin']).toBe(
        'https://another-client.example.org'
      );
    });

    it('NODE_ENV=production must omit stack traces on 403/404/400/500 responses and redact sensitive error logs', async () => {
      await withIsolatedEnv(
        {
          NODE_ENV: 'production',
          TRUST_PROXY: '1',
          CORS_ORIGIN: 'https://app.vitalis.com',
          JWT_ACCESS_SECRET: 'prod_access_secret_at_least_32_characters_long_a',
          JWT_REFRESH_SECRET: 'prod_refresh_secret_at_least_32_characters_long_b'
        },
        async () => {
          const { createApp: createProdApp } = await import('../src/app.js');
          const { errorHandler: prodErrorHandler } =
            await import('../src/middlewares/error.middleware.js');
          const prodApp = createProdApp();

          const forbiddenRes = await request(prodApp)
            .get('/health')
            .set('Origin', 'https://evil.example.com');
          expect(forbiddenRes.status).toBe(403);
          expect(forbiddenRes.body.stack).toBeUndefined();

          const notFoundRes = await request(prodApp).get('/api/v1/does-not-exist');
          expect(notFoundRes.status).toBe(404);
          expect(notFoundRes.body.stack).toBeUndefined();

          const malformedJsonRes = await request(prodApp)
            .post('/api/v1/auth/login')
            .set('Content-Type', 'application/json')
            .send('{"invalidJson":');
          expect(malformedJsonRes.status).toBe(400);
          expect(malformedJsonRes.body.stack).toBeUndefined();

          const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
          try {
            let statusSent;
            let jsonBody;
            const fakeRes = {
              status(code) {
                statusSent = code;
                return this;
              },
              json(payload) {
                jsonBody = payload;
                return this;
              }
            };
            prodErrorHandler(
              new Error('Database failure with password=SuperSecretPassword123!'),
              {},
              fakeRes,
              () => {}
            );

            expect(statusSent).toBe(500);
            expect(jsonBody.status).toBe('error');
            expect(jsonBody.stack).toBeUndefined();

            const loggedErrors = errorSpy.mock.calls.map((args) => args.join(' ')).join('\n');
            expect(loggedErrors).toContain('[Unhandled Error]');
            expect(loggedErrors).toContain('***REDACTED***');
            expect(loggedErrors).not.toContain('SuperSecretPassword123!');
          } finally {
            errorSpy.mockRestore();
          }
        }
      );

      await withIsolatedEnv({ NODE_ENV: 'development', CORS_ORIGIN: '*' }, async () => {
        const { createApp: createDevApp } = await import('../src/app.js');
        const devApp = createDevApp();

        const devNotFound = await request(devApp).get('/api/v1/does-not-exist');
        expect(devNotFound.status).toBe(404);
        expect(typeof devNotFound.body.stack).toBe('string');
      });
    });
  });

  describe('4. Explicit host 0.0.0.0, ALB keep-alive timeouts, DB fault tolerance, and SIGTERM drain in src/server.js', () => {
    it('startServer must bind explicitly to 0.0.0.0 on a dynamic ephemeral port, enforce ALB keep-alive timeouts, and serve GET /health', async () => {
      const hadConnection = mongoose.connection.readyState === 1;
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      let started;

      try {
        started = await startServer({
          port: 0,
          host: '0.0.0.0',
          registerSignalHandlers: false
        });

        expect(started.server.keepAliveTimeout).toBe(65000);
        expect(started.server.headersTimeout).toBe(66000);
        expect(started.server.headersTimeout).toBeGreaterThan(started.server.keepAliveTimeout);

        const boundAddress = started.server.address();
        expect(boundAddress).toBeTruthy();
        expect(boundAddress.address).toBe('0.0.0.0');
        expect(boundAddress.port).toBeGreaterThan(0);

        const healthResponse = await fetch(`http://127.0.0.1:${boundAddress.port}/health`);
        const healthBody = await healthResponse.json();

        expect(healthResponse.status).toBe(200);
        expect(healthBody.status).toBe('success');
        expect(healthBody.data.status).toBe('ok');

        const logs = logSpy.mock.calls.map((args) => args.join(' ')).join('\n');
        expect(logs).toContain('Clinica Vitalis API started successfully');
        expect(logs).toContain('Host: 0.0.0.0');
        expect(logs).toContain(`Port: ${boundAddress.port}`);
      } finally {
        if (started?.server?.listening) {
          started.server.closeIdleConnections?.();
          await new Promise((resolve) => started.server.close(resolve));
        }
        if (!hadConnection && getDBStatus() !== 'disconnected') {
          await disconnectDB();
        }
        logSpy.mockRestore();
      }
    });

    it('startServer without explicit arguments must resolve HOST/PORT from process.env and fall back to config when env values are blank or invalid', async () => {
      const hadConnection = mongoose.connection.readyState === 1;
      const hadEnvPort = Object.prototype.hasOwnProperty.call(process.env, 'PORT');
      const hadEnvHost = Object.prototype.hasOwnProperty.call(process.env, 'HOST');
      const originalEnvPort = process.env.PORT;
      const originalEnvHost = process.env.HOST;
      const originalConfigPort = config.port;
      const originalConfigHost = config.host;
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

      let firstStarted;
      let secondStarted;

      try {
        // 1. Resolve from process.env when explicit arguments are omitted
        process.env.HOST = '127.0.0.1';
        process.env.PORT = '0';

        firstStarted = await startServer({ registerSignalHandlers: false });
        const firstAddr = firstStarted.server.address();
        expect(firstAddr.address).toBe('127.0.0.1');
        expect(firstAddr.port).toBeGreaterThan(0);

        const firstLogs = logSpy.mock.calls.map((args) => args.join(' ')).join('\n');
        expect(firstLogs).toContain('Host: 127.0.0.1');
        expect(firstLogs).toContain(`Health Probe: http://127.0.0.1:${firstAddr.port}/health`);

        firstStarted.server.closeIdleConnections?.();
        await new Promise((resolve) => firstStarted.server.close(resolve));
        firstStarted = null;

        // 2. Fall back to config.host and config.port when process.env values are invalid/blank
        const fallbackPort = await allocateEphemeralPort('127.0.0.1');
        config.host = '127.0.0.1';
        config.port = fallbackPort;
        process.env.HOST = '   ';
        process.env.PORT = 'not-a-port';

        secondStarted = await startServer({ registerSignalHandlers: false });
        const secondAddr = secondStarted.server.address();
        expect(secondAddr.address).toBe('127.0.0.1');
        expect(secondAddr.port).toBe(fallbackPort);
      } finally {
        if (firstStarted?.server?.listening) {
          firstStarted.server.closeIdleConnections?.();
          await new Promise((resolve) => firstStarted.server.close(resolve));
        }
        if (secondStarted?.server?.listening) {
          secondStarted.server.closeIdleConnections?.();
          await new Promise((resolve) => secondStarted.server.close(resolve));
        }
        config.port = originalConfigPort;
        config.host = originalConfigHost;
        if (hadEnvPort) {
          process.env.PORT = originalEnvPort;
        } else {
          delete process.env.PORT;
        }
        if (hadEnvHost) {
          process.env.HOST = originalEnvHost;
        } else {
          delete process.env.HOST;
        }
        if (!hadConnection && getDBStatus() !== 'disconnected') {
          await disconnectDB();
        }
        logSpy.mockRestore();
      }
    });

    it('startServer must reject with EADDRINUSE when the target port is already occupied', async () => {
      const hadConnection = mongoose.connection.readyState === 1;
      const blocker = net.createServer();

      await new Promise((resolve, reject) => {
        blocker.once('error', reject);
        blocker.listen(0, '127.0.0.1', resolve);
      });

      const occupiedPort = blocker.address().port;

      try {
        await expect(
          startServer({
            port: occupiedPort,
            host: '127.0.0.1',
            registerSignalHandlers: false
          })
        ).rejects.toMatchObject({ code: 'EADDRINUSE' });
      } finally {
        await new Promise((resolve) => blocker.close(resolve));
        if (!hadConnection && getDBStatus() !== 'disconnected') {
          await disconnectDB();
        }
      }
    });

    it('connectDB must log error and resolve null without crashing when MongoDB is unreachable', async () => {
      const hadConnection = mongoose.connection.readyState === 1;
      const originalMongoUri = config.mongodbUri;
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const closedPort = await allocateEphemeralPort('127.0.0.1');

      try {
        await disconnectDB();
        config.mongodbUri = `mongodb://127.0.0.1:${closedPort}/clinica_vitalis_test?serverSelectionTimeoutMS=250`;

        const conn = await connectDB();
        expect(conn).toBeNull();
        expect(getDBStatus()).toBe('disconnected');

        const errorLogs = errorSpy.mock.calls.map((args) => args.join(' ')).join('\n');
        expect(errorLogs).toContain('[Database Error] Error connecting to MongoDB:');
      } finally {
        config.mongodbUri = originalMongoUri;
        await disconnectDB();
        if (hadConnection) {
          await connectDB();
        }
        errorSpy.mockRestore();
        warnSpy.mockRestore();
      }
    });

    it('spawned server process must listen on HOST=0.0.0.0 with PORT=0, enforce CORS/health over HTTP, and exit cleanly on SIGTERM', async () => {
      const result = await spawnServerProcess(
        {
          NODE_ENV: 'test',
          HOST: '0.0.0.0',
          PORT: '0',
          TRUST_PROXY: '1',
          CORS_ORIGIN: 'https://app.vitalis.com,https://admin.vitalis.com',
          MONGODB_URI: config.mongodbUri
        },
        async (boundPort) => {
          const allowedRes = await fetch(`http://127.0.0.1:${boundPort}/health`, {
            headers: { Origin: 'https://app.vitalis.com' }
          });
          const allowedBody = await allowedRes.json();

          const blockedRes = await fetch(`http://127.0.0.1:${boundPort}/health`, {
            headers: { Origin: 'https://evil.example.com' }
          });

          return {
            boundPort,
            allowedStatus: allowedRes.status,
            allowedCorsHeader: allowedRes.headers.get('access-control-allow-origin'),
            allowedHealthStatus: allowedBody?.data?.status,
            blockedStatus: blockedRes.status
          };
        }
      );

      expect(result.code).toBe(0);
      expect(result.stdout).toContain('Clinica Vitalis API started successfully');
      expect(result.stdout).toContain('Host: 0.0.0.0');
      expect(result.stdout).toContain('[Server] Connections closed. Process terminated.');
      expect(result.readyResult).toMatchObject({
        allowedStatus: 200,
        allowedCorsHeader: 'https://app.vitalis.com',
        allowedHealthStatus: 'ok',
        blockedStatus: 403
      });
      expect(result.readyResult.boundPort).toBeGreaterThan(0);
    });

    it('spawned server process must still boot, serve /health 200, and report DB disconnected before Replica Set rs.initiate()', async () => {
      const closedPort = await allocateEphemeralPort('127.0.0.1');
      const result = await spawnServerProcess(
        {
          NODE_ENV: 'test',
          HOST: '0.0.0.0',
          PORT: '0',
          TRUST_PROXY: '1',
          CORS_ORIGIN: '*',
          MONGODB_URI: `mongodb://127.0.0.1:${closedPort}/clinica_vitalis_test?serverSelectionTimeoutMS=250`
        },
        async (boundPort) => {
          const shallowRes = await fetch(`http://127.0.0.1:${boundPort}/health`, {
            headers: { 'User-Agent': 'ELB-HealthChecker/2.0' }
          });
          const shallowBody = await shallowRes.json();

          const deepRes = await fetch(`http://127.0.0.1:${boundPort}/api/v1/health`);
          const deepBody = await deepRes.json();

          return {
            shallowStatus: shallowRes.status,
            shallowOk: shallowBody?.data?.status,
            deepStatus: deepRes.status,
            deepDbStatus: deepBody?.data?.database?.status
          };
        }
      );

      expect(result.code).toBe(0);
      expect(result.stderr).toContain('[Database Error] Error connecting to MongoDB:');
      expect(result.stderr).toContain(
        '[Database] Scheduling initial MongoDB reconnect attempt #1 in'
      );
      expect(result.stdout).toContain('[Server] Connections closed. Process terminated.');
      expect(result.readyResult).toEqual({
        shallowStatus: 200,
        shallowOk: 'ok',
        deepStatus: 200,
        deepDbStatus: 'disconnected'
      });
    });

    it('SIGTERM shutdown must close idle keep-alive ALB sockets immediately while draining active in-flight HTTP requests', async () => {
      const hadConnection = mongoose.connection.readyState === 1;
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {});
      const keepAliveAgent = new http.Agent({ keepAlive: true });
      let started;

      try {
        started = await startServer({
          port: 0,
          host: '127.0.0.1',
          registerSignalHandlers: false
        });
        const { port } = started.server.address();

        // 1. Complete one keep-alive request so an idle socket remains pooled like AWS ALB
        await new Promise((resolve, reject) => {
          const req = http.get(
            { hostname: '127.0.0.1', port, path: '/health', agent: keepAliveAgent },
            (res) => {
              res.resume();
              res.on('end', resolve);
            }
          );
          req.on('error', reject);
        });

        const idleSocket = keepAliveAgent.freeSockets[`127.0.0.1:${port}:`]?.[0];
        expect(idleSocket).toBeTruthy();

        let idleSocketClosed = false;
        idleSocket.once('close', () => {
          idleSocketClosed = true;
        });

        // 2. Start an active in-flight request that pauses mid-body until after SIGTERM begins
        const inflightArrived = new Promise((resolve) => {
          started.server.once('request', resolve);
        });

        let inflightReq;
        const inflightPromise = new Promise((resolve, reject) => {
          inflightReq = http.request(
            {
              hostname: '127.0.0.1',
              port,
              path: '/api/v1/auth/login',
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Content-Length': '2'
              }
            },
            (res) => {
              let body = '';
              res.on('data', (chunk) => {
                body += chunk.toString();
              });
              res.on('end', () => resolve({ status: res.statusCode, body }));
            }
          );
          inflightReq.on('error', reject);
          inflightReq.once('socket', (sock) => {
            sock.once('connect', () => {
              inflightReq.write('{');
            });
          });
        });

        await inflightArrived;

        // 3. Initiate graceful shutdown while the second request is still streaming its body
        let shutdownFinished = false;
        const shutdownPromise = started.shutdown('SIGTERM').then(() => {
          shutdownFinished = true;
        });

        // Yield briefly to confirm idle socket is closed, while in-flight request keeps server alive
        await new Promise((resolve) => setImmediate(resolve));
        expect(shutdownFinished).toBe(false);

        // 4. Finish sending the in-flight request body; server must respond 400 and then terminate cleanly
        inflightReq.write('}');
        inflightReq.end();

        const [inflightResponse] = await Promise.all([inflightPromise, shutdownPromise]);
        expect(inflightResponse.status).toBe(400);
        expect(idleSocketClosed).toBe(true);
        expect(shutdownFinished).toBe(true);
        expect(exitSpy).toHaveBeenCalledTimes(1);
        expect(exitSpy).toHaveBeenCalledWith(0);
      } finally {
        keepAliveAgent.destroy();
        if (started?.server?.listening) {
          started.server.closeIdleConnections?.();
          await new Promise((resolve) => started.server.close(resolve));
        }
        if (hadConnection && getDBStatus() === 'disconnected') {
          await connectDB();
        }
        exitSpy.mockRestore();
        logSpy.mockRestore();
      }
    });

    describe('Initial MongoDB reconnection backoff & manager', () => {
      it('computeReconnectDelayMs must follow bounded 5s -> 10s -> 20s -> 30s backoff and respect jitter bounds', () => {
        expect(INITIAL_RECONNECT_DEFAULTS).toEqual({
          initialDelayMs: 5000,
          maxDelayMs: 30000,
          backoffFactor: 2,
          jitterFactor: 0.2
        });

        expect([1, 2, 3, 4, 5].map((n) => computeReconnectDelayMs(n, { jitterFactor: 0 }))).toEqual(
          [5000, 10000, 20000, 30000, 30000]
        );

        expect(computeReconnectDelayMs(0, { jitterFactor: 0 })).toBe(5000);
        expect(computeReconnectDelayMs(-3, { jitterFactor: 0 })).toBe(5000);

        const defaultAttempt1 = computeReconnectDelayMs(1);
        expect(defaultAttempt1).toBeGreaterThanOrEqual(4000);
        expect(defaultAttempt1).toBeLessThanOrEqual(6000);

        expect(computeReconnectDelayMs(1, { random: () => 0 })).toBe(4000);
        expect(computeReconnectDelayMs(1, { random: () => 1 })).toBe(6000);
        expect(computeReconnectDelayMs(4, { random: () => 1 })).toBe(30000);
        expect(
          computeReconnectDelayMs(1, { initialDelayMs: 1, jitterFactor: 0.9, random: () => 0 })
        ).toBe(1);
      });

      it('createDBReconnectManager must retry with single-flight guard until connected and stop further attempts', async () => {
        const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const emitter = new EventEmitter();
        let connected = false;
        let attempts = 0;

        const connect = jest.fn(async () => {
          attempts += 1;
          if (attempts < 3) {
            return null;
          }
          connected = true;
          return { connection: { host: '10.0.10.10', name: 'clinica_vitalis' } };
        });

        const manager = createDBReconnectManager({
          connect,
          initialDelayMs: 15,
          maxDelayMs: 40,
          jitterFactor: 0,
          isConnected: () => connected,
          connectionEvents: emitter
        });

        try {
          manager.start();
          manager.start(); // Duplicate start must be ignored (single-flight)
          expect(manager.isRunning()).toBe(true);

          const deadline = Date.now() + 2000;
          while (!connected && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 15));
          }
          await new Promise((resolve) => setTimeout(resolve, 60));

          expect(connected).toBe(true);
          expect(connect).toHaveBeenCalledTimes(3);
          expect(manager.isRunning()).toBe(false);

          const infoLogs = logSpy.mock.calls.map((args) => args.join(' ')).join('\n');
          expect(infoLogs).toContain(
            '[Database] Initial MongoDB reconnection succeeded on attempt #3'
          );
        } finally {
          await manager.stop();
          logSpy.mockRestore();
          warnSpy.mockRestore();
        }
      });

      it('createDBReconnectManager must recover from rejected connect attempts and ignore start when already connected', async () => {
        const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const emitter = new EventEmitter();

        const alreadyConnectedManager = createDBReconnectManager({
          connect: jest.fn(),
          isConnected: () => true,
          connectionEvents: emitter
        });
        alreadyConnectedManager.start();
        expect(alreadyConnectedManager.isRunning()).toBe(false);
        await alreadyConnectedManager.stop();

        let attempts = 0;
        let connected = false;
        const connect = jest.fn(async () => {
          attempts += 1;
          if (attempts === 1) {
            throw new Error('Transient socket reset');
          }
          connected = true;
          return { ok: true };
        });

        const manager = createDBReconnectManager({
          connect,
          initialDelayMs: 15,
          maxDelayMs: 30,
          jitterFactor: 0,
          isConnected: () => connected,
          connectionEvents: emitter
        });

        try {
          manager.start();
          const deadline = Date.now() + 2000;
          while (!connected && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 15));
          }

          expect(connected).toBe(true);
          expect(connect).toHaveBeenCalledTimes(2);
          const errorLogs = errorSpy.mock.calls.map((args) => args.join(' ')).join('\n');
          expect(errorLogs).toContain(
            'Initial reconnect attempt #1 failed: Transient socket reset'
          );
        } finally {
          await manager.stop();
          logSpy.mockRestore();
          warnSpy.mockRestore();
          errorSpy.mockRestore();
        }
      });

      it('createDBReconnectManager must cancel pending timers on external connected event and await in-flight attempt during stop()', async () => {
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const emitter = new EventEmitter();

        try {
          // 1. Cancel cleanly on external 'connected' event
          const neverCalledConnect = jest.fn();
          const externalMgr = createDBReconnectManager({
            connect: neverCalledConnect,
            initialDelayMs: 200,
            maxDelayMs: 500,
            jitterFactor: 0,
            isConnected: () => false,
            connectionEvents: emitter
          });
          externalMgr.start();
          expect(externalMgr.isRunning()).toBe(true);
          emitter.emit('connected');
          expect(externalMgr.isRunning()).toBe(false);
          await new Promise((resolve) => setTimeout(resolve, 50));
          expect(neverCalledConnect).not.toHaveBeenCalled();
          await externalMgr.stop();

          // 2. Await slow in-flight attempt inside stop() and prevent follow-up scheduling
          let markAttemptStarted;
          const attemptStarted = new Promise((resolve) => {
            markAttemptStarted = resolve;
          });
          let resolveAttempt;
          const slowConnect = jest.fn(
            () =>
              new Promise((done) => {
                markAttemptStarted();
                resolveAttempt = done;
              })
          );
          const slowMgr = createDBReconnectManager({
            connect: slowConnect,
            initialDelayMs: 10,
            maxDelayMs: 20,
            jitterFactor: 0,
            isConnected: () => false,
            connectionEvents: emitter
          });

          try {
            slowMgr.start();
            await attemptStarted;

            let stopResolved = false;
            const stopPromise = slowMgr.stop().then(() => {
              stopResolved = true;
            });

            await new Promise((resolve) => setTimeout(resolve, 20));
            expect(stopResolved).toBe(false);

            resolveAttempt(null);
            await stopPromise;
            expect(stopResolved).toBe(true);

            // Once stopped, late start() stays inert and no further connect runs
            slowMgr.start();
            expect(slowMgr.isRunning()).toBe(false);
            expect(slowConnect).toHaveBeenCalledTimes(1);
          } finally {
            await slowMgr.stop();
          }
        } finally {
          warnSpy.mockRestore();
        }
      });
    });

    describe('E2E runtime MongoDB reconnection & SIGTERM cancellation', () => {
      it('startServer must recover from initial MongoDB unavailability over HTTP via Pattern B retries without restarting the HTTP server', async () => {
        const hadConnection = mongoose.connection.readyState === 1;
        const originalMongoUri = config.mongodbUri;
        const closedPort = await allocateEphemeralPort('127.0.0.1');
        const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {});
        let started;

        try {
          await disconnectDB();
          config.mongodbUri = `mongodb://127.0.0.1:${closedPort}/clinica_vitalis_test?serverSelectionTimeoutMS=250`;

          const emitter = new EventEmitter();
          let retryCalls = 0;
          let simulatedConnected = false;

          started = await startServer({
            port: 0,
            host: '127.0.0.1',
            registerSignalHandlers: false,
            dbRetry: {
              initialDelayMs: 30,
              maxDelayMs: 60,
              jitterFactor: 0,
              isConnected: () => simulatedConnected,
              connectionEvents: emitter,
              connect: async () => {
                retryCalls += 1;
                if (retryCalls < 2) {
                  return null;
                }
                simulatedConnected = true;
                return { readyState: 1 };
              }
            }
          });

          const { port } = started.server.address();
          const healthRes = await fetch(`http://127.0.0.1:${port}/health`);
          expect(healthRes.status).toBe(200);

          await waitForCondition(() => simulatedConnected && retryCalls === 2, {
            timeoutMs: 5000,
            intervalMs: 20
          });

          // Wait one tick so the post-connect success log runs cleanly before asserting logs
          await new Promise((resolve) => setTimeout(resolve, 20));
          const logs = logSpy.mock.calls.map((args) => args.join(' ')).join('\n');
          expect(logs).toContain('[Database] Initial MongoDB reconnection succeeded on attempt #2');

          await started.shutdown('SIGTERM');
          expect(exitSpy).toHaveBeenCalledTimes(1);
          expect(exitSpy).toHaveBeenCalledWith(0);
        } finally {
          if (started?.server?.listening) {
            started.server.closeIdleConnections?.();
            await new Promise((resolve) => started.server.close(resolve));
          }
          config.mongodbUri = originalMongoUri;
          await disconnectDB();
          if (hadConnection) {
            await connectDB();
          }
          exitSpy.mockRestore();
          errorSpy.mockRestore();
          warnSpy.mockRestore();
          logSpy.mockRestore();
        }
      }, 10000);

      it('startServer shutdown on SIGTERM must cancel pending DB reconnect backoff timer before any retry fires', async () => {
        const hadConnection = mongoose.connection.readyState === 1;
        const originalMongoUri = config.mongodbUri;
        const closedPort = await allocateEphemeralPort('127.0.0.1');
        const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {});
        let started;

        try {
          await disconnectDB();
          config.mongodbUri = `mongodb://127.0.0.1:${closedPort}/clinica_vitalis_test?serverSelectionTimeoutMS=250`;

          const slowRetryConnect = jest.fn().mockResolvedValue(null);
          started = await startServer({
            port: 0,
            host: '127.0.0.1',
            registerSignalHandlers: false,
            dbRetry: {
              initialDelayMs: 1500,
              maxDelayMs: 3000,
              jitterFactor: 0,
              isConnected: () => false,
              connectionEvents: new EventEmitter(),
              connect: slowRetryConnect
            }
          });

          const warnLogs = warnSpy.mock.calls.map((args) => args.join(' ')).join('\n');
          expect(warnLogs).toContain(
            '[Database] Scheduling initial MongoDB reconnect attempt #1 in 1500ms...'
          );

          await started.shutdown('SIGTERM');
          expect(exitSpy).toHaveBeenCalledTimes(1);
          expect(exitSpy).toHaveBeenCalledWith(0);
          expect(slowRetryConnect).not.toHaveBeenCalled();

          // Yield briefly to confirm timer cancellation remains effective with no stray invocation
          await new Promise((resolve) => setTimeout(resolve, 60));
          expect(slowRetryConnect).not.toHaveBeenCalled();
        } finally {
          if (started?.server?.listening) {
            started.server.closeIdleConnections?.();
            await new Promise((resolve) => started.server.close(resolve));
          }
          config.mongodbUri = originalMongoUri;
          await disconnectDB();
          if (hadConnection) {
            await connectDB();
          }
          exitSpy.mockRestore();
          errorSpy.mockRestore();
          warnSpy.mockRestore();
          logSpy.mockRestore();
        }
      }, 10000);

      it('startServer with real TCP proxy must automatically transition /api/v1/health from disconnected to connected once MongoDB becomes reachable', async () => {
        const hadConnection = mongoose.connection.readyState === 1;
        const originalMongoUri = config.mongodbUri;
        const mongoTarget = parseMongoTarget(originalMongoUri);
        const mongoReachable = await isTcpPortReachable(mongoTarget.port, mongoTarget.host);
        const proxyPort = await allocateEphemeralPort('127.0.0.1');
        const proxy = createMongoTcpProxy({
          listenPort: proxyPort,
          targetHost: mongoTarget.host,
          targetPort: mongoTarget.port
        });

        const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {});
        let started;

        try {
          await disconnectDB();
          config.mongodbUri = buildProxiedMongoUri(originalMongoUri, proxyPort);

          started = await startServer({
            port: 0,
            host: '127.0.0.1',
            registerSignalHandlers: false,
            dbRetry: {
              initialDelayMs: 80,
              maxDelayMs: 160,
              jitterFactor: 0
            }
          });

          const { port } = started.server.address();
          const shallowRes = await fetch(`http://127.0.0.1:${port}/health`);
          expect(shallowRes.status).toBe(200);

          const beforeProxyRes = await fetch(`http://127.0.0.1:${port}/api/v1/health`);
          const beforeProxyBody = await beforeProxyRes.json();
          expect(beforeProxyRes.status).toBe(200);
          expect(beforeProxyBody?.data?.database?.status).toBe('disconnected');

          // Simulate delayed MongoDB startup / Replica Set rs.initiate() by opening the TCP proxy
          const initialErrorCount = errorSpy.mock.calls.length;
          await proxy.start();

          if (mongoReachable) {
            const recoveredBody = await waitForCondition(
              async () => {
                const res = await fetch(`http://127.0.0.1:${port}/api/v1/health`);
                const body = await res.json();
                return body?.data?.database?.status === 'connected' ? body : null;
              },
              { timeoutMs: 12000, intervalMs: 100 }
            );
            expect(recoveredBody?.data?.database?.status).toBe('connected');

            // Verify real DB-backed authentication query executes cleanly without Mongoose buffering timeout
            const loginRes = await fetch(`http://127.0.0.1:${port}/api/v1/auth/login`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                email: 'nonexistent-probe@vitalis.test',
                password: 'Password123!'
              })
            });
            expect(loginRes.status).toBe(401);
          } else {
            // Offline sandbox fallback: confirm scheduled retry hits proxy forwarding to refused upstream cleanly
            await waitForCondition(() => errorSpy.mock.calls.length > initialErrorCount, {
              timeoutMs: 6000,
              intervalMs: 50
            });
            const warnLogs = warnSpy.mock.calls.map((args) => args.join(' ')).join('\n');
            expect(warnLogs).toContain(
              '[Database] Scheduling initial MongoDB reconnect attempt #1 in 80ms...'
            );
          }

          await started.shutdown('SIGTERM');
          expect(exitSpy).toHaveBeenCalledTimes(1);
          expect(exitSpy).toHaveBeenCalledWith(0);
        } finally {
          if (started?.server?.listening) {
            started.server.closeIdleConnections?.();
            await new Promise((resolve) => started.server.close(resolve));
          }
          config.mongodbUri = originalMongoUri;
          await disconnectDB();
          await proxy.stop();
          if (hadConnection) {
            await connectDB();
          }
          exitSpy.mockRestore();
          errorSpy.mockRestore();
          warnSpy.mockRestore();
          logSpy.mockRestore();
        }
      }, 20000);

      it('spawned server process must automatically recover MongoDB connection via Pattern B backoff when TCP proxy opens after boot and exit cleanly on SIGTERM', async () => {
        const mongoTarget = parseMongoTarget(config.mongodbUri);
        const mongoReachable = await isTcpPortReachable(mongoTarget.port, mongoTarget.host);
        const proxyPort = await allocateEphemeralPort('127.0.0.1');
        const proxy = createMongoTcpProxy({
          listenPort: proxyPort,
          targetHost: mongoTarget.host,
          targetPort: mongoTarget.port
        });
        const proxiedUri = buildProxiedMongoUri(config.mongodbUri, proxyPort);

        try {
          const result = await spawnServerProcess(
            {
              NODE_ENV: 'test',
              HOST: '0.0.0.0',
              PORT: '0',
              TRUST_PROXY: '1',
              CORS_ORIGIN: '*',
              MONGODB_URI: proxiedUri
            },
            async (boundPort) => {
              const shallowRes = await fetch(`http://127.0.0.1:${boundPort}/health`, {
                headers: { 'User-Agent': 'ELB-HealthChecker/2.0' }
              });
              const initialHealthRes = await fetch(`http://127.0.0.1:${boundPort}/api/v1/health`);
              const initialHealthBody = await initialHealthRes.json();
              const initialDbStatus = initialHealthBody?.data?.database?.status;

              if (!mongoReachable) {
                return {
                  shallowStatus: shallowRes.status,
                  initialDbStatus,
                  recoveredDbStatus: null,
                  loginStatus: null
                };
              }

              // Open TCP proxy right after booting with unreachable DB to simulate rs.initiate() finishing post-boot
              await proxy.start();

              const recoveredBody = await waitForCondition(
                async () => {
                  const res = await fetch(`http://127.0.0.1:${boundPort}/api/v1/health`);
                  const body = await res.json();
                  return body?.data?.database?.status === 'connected' ? body : null;
                },
                { timeoutMs: 14000, intervalMs: 150 }
              );

              const loginRes = await fetch(`http://127.0.0.1:${boundPort}/api/v1/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  email: 'nonexistent-probe@vitalis.test',
                  password: 'Password123!'
                })
              });

              return {
                shallowStatus: shallowRes.status,
                initialDbStatus,
                recoveredDbStatus: recoveredBody?.data?.database?.status,
                loginStatus: loginRes.status
              };
            },
            22000
          );

          expect(result.code).toBe(0);
          expect(result.stderr).toContain('[Database Error] Error connecting to MongoDB:');
          expect(result.stderr).toContain(
            '[Database] Scheduling initial MongoDB reconnect attempt #1 in'
          );
          expect(result.stdout).toContain('[Server] Connections closed. Process terminated.');
          expect(result.readyResult.shallowStatus).toBe(200);
          expect(result.readyResult.initialDbStatus).toBe('disconnected');

          if (mongoReachable) {
            expect(result.readyResult.recoveredDbStatus).toBe('connected');
            expect(result.readyResult.loginStatus).toBe(401);
            expect(result.stdout).toMatch(
              /\[Database\] Initial MongoDB reconnection succeeded on attempt #\d+/
            );
          }
        } finally {
          await proxy.stop();
        }
      }, 28000);
    });
  });
});
