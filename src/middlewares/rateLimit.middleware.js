import { rateLimit } from 'express-rate-limit';
import { config } from '../config/env.js';

/**
 * Creates a rate-limiting middleware for sensitive authentication endpoints.
 * Disabled automatically when `NODE_ENV=test` unless explicitly overridden.
 *
 * @param {object} [options]
 * @returns {import('express').RequestHandler}
 */
export const createAuthRateLimiter = ({
  windowMs = 15 * 60 * 1000,
  limit = 20,
  skip = () => config.nodeEnv === 'test'
} = {}) =>
  rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip,
    validate: { trustProxy: false },
    handler: (req, res) => {
      res.status(429).json({
        status: 'fail',
        statusCode: 429,
        message: 'Too many authentication requests, please try again later'
      });
    }
  });

export const authRateLimiter = createAuthRateLimiter();
