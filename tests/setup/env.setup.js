/**
 * Environment configuration for the automated test suite.
 *
 * Runs before each test file loads (Jest `setupFiles`), i.e., before
 * `src/config/env.js` calls `dotenv.config()`. Because dotenv does not
 * overwrite variables already set in `process.env`, the values configured here
 * take precedence over the development `.env` file.
 *
 * Goals:
 *  - Enforce `NODE_ENV=test`.
 *  - Isolate tests in a dedicated database (`*_test`) so mass cleanup deletes
 *    (`deleteMany({})`) never affect `clinica_vitalis` development data.
 */

import dotenv from 'dotenv';

export const DEFAULT_TEST_MONGODB_URI = 'mongodb://localhost:27017/clinica_vitalis_test';

/**
 * Extracts the database name from single-host, SRV, or multi-seed Replica Set MongoDB URIs
 * (e.g. `mongodb://10.0.10.10:27017,10.0.20.10:27017/clinica_vitalis_test?replicaSet=rs0`).
 * @param {string} uri
 * @returns {string}
 */
export const extractMongoDatabaseName = (uri) => {
  if (typeof uri !== 'string' || !uri.trim()) {
    return '';
  }

  const withoutQuery = uri.trim().split('?')[0].split('#')[0];
  const schemeIndex = withoutQuery.indexOf('://');
  const afterScheme = schemeIndex === -1 ? withoutQuery : withoutQuery.slice(schemeIndex + 3);
  const slashIndex = afterScheme.indexOf('/');

  if (slashIndex === -1) {
    return '';
  }

  return afterScheme.slice(slashIndex + 1).replace(/^\/+|\/+$/g, '');
};

// Load .env to respect a custom MONGODB_URI_TEST; then explicitly override
// NODE_ENV and MONGODB_URI with test environment values
dotenv.config();

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = process.env.MONGODB_URI_TEST || DEFAULT_TEST_MONGODB_URI;

// Safeguard: abort if the test URI does not point to a test database
const dbName = extractMongoDatabaseName(process.env.MONGODB_URI);
if (!dbName.endsWith('_test')) {
  throw new Error(
    `❌ Test database must end with "_test" to protect development data (received: "${dbName}").`
  );
}
