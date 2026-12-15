// Minimum coverage threshold required for critical business logic
const CRITICAL_THRESHOLD = { statements: 80, branches: 80, functions: 80, lines: 80 };

export default {
  testEnvironment: 'node',
  transform: {},
  testMatch: ['**/tests/**/*.test.js'],
  verbose: true,
  // Forces NODE_ENV=test and an isolated database (*_test) before loading each suite
  setupFiles: ['<rootDir>/tests/setup/env.setup.js'],
  // Serial suite execution; all suites share the same MongoDB instance and
  // some perform full collection cleanups (deleteMany({})), so parallel execution
  // could cause interference and flaky test results
  maxWorkers: 1,
  // Timeout margin for MongoDB connection and index synchronization hooks
  testTimeout: 15000,

  // Coverage audit (npm run test:coverage)
  // Native V8 provider: instruments ES modules without transpilation (transform: {})
  coverageProvider: 'v8',
  coverageDirectory: 'coverage',
  coverageReporters: ['text', 'text-summary', 'json-summary', 'lcov'],
  // Only process entry points (HTTP bootstrap and CLI seed script) are excluded,
  // as they contain no business logic and are verified separately
  collectCoverageFrom: ['src/**/*.js', '!src/server.js', '!src/scripts/**'],
  // Glob thresholds are evaluated file by file; remaining files
  // (controllers, models, schemas, routes, and config) are aggregated under "global"
  coverageThreshold: {
    global: CRITICAL_THRESHOLD,
    './src/modules/**/*.service.js': CRITICAL_THRESHOLD,
    './src/middlewares/**/*.js': CRITICAL_THRESHOLD,
    './src/utils/**/*.js': CRITICAL_THRESHOLD
  }
};
