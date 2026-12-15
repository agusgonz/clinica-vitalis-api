import { config } from './env.js';
import { ApiError } from '../utils/apiError.js';

/**
 * Parses and normalizes comma-separated or array-based CORS origin definitions.
 * @param {string | string[] | undefined} rawCorsOrigin
 * @returns {string[]}
 */
export const parseCorsOrigins = (rawCorsOrigin) => {
  const rawItems = Array.isArray(rawCorsOrigin)
    ? rawCorsOrigin
    : String(rawCorsOrigin ?? '').split(',');

  const normalized = rawItems
    .map((entry) => String(entry ?? '').trim())
    .filter(Boolean)
    .map((entry) => (entry === '*' ? '*' : entry.replace(/\/+$/, '')));

  return [...new Set(normalized)];
};

export const corsOptions = {
  origin: (origin, callback) => {
    // Allow requests without an Origin header (e.g., Flutter mobile clients, curl, ALB probes)
    if (!origin) {
      return callback(null, true);
    }

    const allowedOrigins = parseCorsOrigins(config.corsOrigin);
    const normalizedOrigin = origin.replace(/\/+$/, '');

    if (allowedOrigins.includes('*') || allowedOrigins.includes(normalizedOrigin)) {
      return callback(null, true);
    }

    return callback(ApiError.forbidden(`Origin ${origin} not allowed by CORS policy`));
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
  credentials: true
};
