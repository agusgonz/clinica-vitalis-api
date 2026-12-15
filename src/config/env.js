import { isIP } from 'net';
import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

export const TRUST_PROXY_PRESETS = new Set(['loopback', 'linklocal', 'uniquelocal']);

/**
 * Validates whether a token is a valid IPv4/IPv6 address or CIDR range.
 * @param {string} token
 * @returns {boolean}
 */
export const isValidIpOrCidr = (token) => {
  if (typeof token !== 'string' || !token) {
    return false;
  }

  const slashIndex = token.indexOf('/');
  if (slashIndex === -1) {
    return isIP(token) !== 0;
  }

  if (token.indexOf('/', slashIndex + 1) !== -1) {
    return false;
  }

  const ipPart = token.slice(0, slashIndex);
  const prefixPart = token.slice(slashIndex + 1);
  const ipVersion = isIP(ipPart);

  if (ipVersion === 0 || !/^\d+$/.test(prefixPart)) {
    return false;
  }

  const prefix = Number(prefixPart);
  const maxPrefix = ipVersion === 4 ? 32 : 128;
  return prefix >= 0 && prefix <= maxPrefix;
};

/**
 * Parses and validates Express `trust proxy` configuration from environment input.
 * Supports booleans, non-negative integer hop counts, Express subnet presets, or IP/CIDR lists.
 * @param {unknown} rawValue
 * @returns {boolean | number | string}
 */
export const parseTrustProxy = (rawValue) => {
  if (rawValue === undefined || rawValue === null) {
    return false;
  }

  if (typeof rawValue === 'boolean') {
    return rawValue;
  }

  if (typeof rawValue === 'number') {
    if (Number.isInteger(rawValue) && rawValue >= 0) {
      return rawValue;
    }
    throw new Error('TRUST_PROXY numeric hop count must be a non-negative integer');
  }

  if (typeof rawValue !== 'string') {
    throw new Error('TRUST_PROXY must be a boolean, non-negative integer, preset, or IP/CIDR list');
  }

  const trimmed = rawValue.trim();
  if (trimmed === '') {
    return false;
  }

  const lower = trimmed.toLowerCase();
  if (lower === 'true') {
    return true;
  }
  if (lower === 'false') {
    return false;
  }

  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed);
  }

  const tokens = trimmed.split(',').map((entry) => entry.trim());
  if (tokens.some((entry) => entry === '')) {
    throw new Error('TRUST_PROXY list must not contain empty entries');
  }

  const invalidToken = tokens.find(
    (entry) => !TRUST_PROXY_PRESETS.has(entry.toLowerCase()) && !isValidIpOrCidr(entry)
  );
  if (invalidToken) {
    throw new Error(
      `Invalid TRUST_PROXY value "${invalidToken}". Expected boolean, hop count, Express preset (loopback, linklocal, uniquelocal), or valid IP/CIDR`
    );
  }

  return tokens
    .map((entry) => (TRUST_PROXY_PRESETS.has(entry.toLowerCase()) ? entry.toLowerCase() : entry))
    .join(',');
};

/**
 * Parses and validates `CORS_ORIGIN` as `"*"` or a comma-separated list of bare HTTP/HTTPS origins.
 * @param {unknown} rawValue
 * @returns {string[]}
 */
export const parseCorsOriginList = (rawValue) => {
  if (rawValue === undefined || rawValue === null) {
    return ['*'];
  }

  if (typeof rawValue !== 'string') {
    throw new Error('CORS_ORIGIN must be "*" or a comma-separated list of HTTP/HTTPS origins');
  }

  const trimmed = rawValue.trim();
  if (trimmed === '') {
    return ['*'];
  }

  const rawEntries = trimmed.split(',').map((entry) => entry.trim());
  if (rawEntries.some((entry) => entry === '')) {
    throw new Error('CORS_ORIGIN must not contain empty entries');
  }

  if (rawEntries.includes('*')) {
    if (rawEntries.length > 1) {
      throw new Error('CORS_ORIGIN cannot mix wildcard "*" with specific origins');
    }
    return ['*'];
  }

  const normalizedOrigins = rawEntries.map((entry) => {
    const candidate = entry.replace(/\/+$/, '');
    let parsedUrl;
    try {
      parsedUrl = new URL(candidate);
    } catch {
      throw new Error(`Invalid CORS_ORIGIN entry "${entry}". Expected a valid HTTP/HTTPS origin`);
    }

    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new Error(
        `Invalid CORS_ORIGIN protocol in "${entry}". Only http and https are allowed`
      );
    }

    if (
      parsedUrl.pathname !== '/' ||
      parsedUrl.search ||
      parsedUrl.hash ||
      parsedUrl.username ||
      parsedUrl.password
    ) {
      throw new Error(
        `CORS_ORIGIN entry "${entry}" must be a bare origin without path, query, hash, or credentials`
      );
    }

    return parsedUrl.origin;
  });

  return [...new Set(normalizedOrigins)];
};

const firebaseServiceAccountSchema = z
  .object({
    project_id: z.string().trim().min(1, 'FIREBASE_SERVICE_ACCOUNT_KEY.project_id is required'),
    client_email: z
      .string()
      .trim()
      .email('FIREBASE_SERVICE_ACCOUNT_KEY.client_email must be a valid email'),
    private_key: z.string().trim().min(1, 'FIREBASE_SERVICE_ACCOUNT_KEY.private_key is required')
  })
  .passthrough();

/**
 * Parses and validates optional Firebase Service Account credentials from JSON string or object.
 * Returns null when unset/blank so local dev and tests can run without FCM credentials.
 * @param {unknown} rawValue
 * @returns {Record<string, unknown> | null}
 */
export const parseFirebaseServiceAccountKey = (rawValue) => {
  if (rawValue === undefined || rawValue === null) {
    return null;
  }

  let parsedObject;

  if (typeof rawValue === 'string') {
    const trimmed = rawValue.trim();
    if (trimmed === '') {
      return null;
    }
    try {
      parsedObject = JSON.parse(trimmed);
    } catch {
      throw new Error('FIREBASE_SERVICE_ACCOUNT_KEY must be a valid JSON string');
    }
  } else if (typeof rawValue === 'object' && !Array.isArray(rawValue)) {
    parsedObject = rawValue;
  } else {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_KEY must be a JSON string or service account object');
  }

  const validation = firebaseServiceAccountSchema.safeParse(parsedObject);
  if (!validation.success) {
    const message = validation.error.issues[0]?.message || 'Invalid Firebase service account key';
    throw new Error(message);
  }

  return {
    ...validation.data,
    private_key: validation.data.private_key.replace(/\\n/g, '\n')
  };
};

const DEV_JWT_ACCESS_SECRET = 'vitalis_dev_access_secret_key_2026';
const DEV_JWT_REFRESH_SECRET = 'vitalis_dev_refresh_secret_key_2026';
const MIN_PROD_JWT_SECRET_LENGTH = 32;

const emptyStringToUndefined = (val) =>
  typeof val === 'string' && val.trim() === '' ? undefined : val;

// Declarative Zod validation schema for environment variables
export const envSchema = z
  .object({
    HOST: z.preprocess(
      emptyStringToUndefined,
      z
        .string({ invalid_type_error: 'HOST must be a string' })
        .trim()
        .min(1, 'HOST must not be empty')
        .refine((val) => !/\s/.test(val), 'HOST must not contain whitespace')
        .default('0.0.0.0')
    ),
    PORT: z.preprocess(
      (val) => {
        if (val === undefined || val === null) return undefined;
        if (typeof val === 'string') {
          const trimmed = val.trim();
          return trimmed === '' ? undefined : trimmed;
        }
        if (typeof val === 'boolean') return NaN;
        return val;
      },
      z.coerce
        .number({ invalid_type_error: 'PORT must be a valid integer between 0 and 65535' })
        .int('PORT must be an integer')
        .min(0, 'PORT must be between 0 and 65535')
        .max(65535, 'PORT must be between 0 and 65535')
        .default(3000)
    ),
    TRUST_PROXY: z.unknown().transform((val, ctx) => {
      try {
        return parseTrustProxy(val);
      } catch (error) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: error.message
        });
        return z.NEVER;
      }
    }),
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    MONGODB_URI: z.string().default('mongodb://localhost:27017/clinica_vitalis'),
    CORS_ORIGIN: z.unknown().transform((val, ctx) => {
      try {
        return parseCorsOriginList(val);
      } catch (error) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: error.message
        });
        return z.NEVER;
      }
    }),
    JWT_ACCESS_SECRET: z.preprocess(
      emptyStringToUndefined,
      z.string().trim().min(1, 'JWT_ACCESS_SECRET must not be empty').default(DEV_JWT_ACCESS_SECRET)
    ),
    JWT_ACCESS_EXPIRES_IN: z.string().default('15m'),
    JWT_REFRESH_SECRET: z.preprocess(
      emptyStringToUndefined,
      z
        .string()
        .trim()
        .min(1, 'JWT_REFRESH_SECRET must not be empty')
        .default(DEV_JWT_REFRESH_SECRET)
    ),
    JWT_REFRESH_EXPIRES_IN: z.string().default('7d'),
    INITIAL_ADMIN_EMAIL: z.preprocess(emptyStringToUndefined, z.string().trim().email().optional()),
    INITIAL_ADMIN_PASSWORD: z.preprocess(emptyStringToUndefined, z.string().min(8).optional()),
    FIREBASE_SERVICE_ACCOUNT_KEY: z.unknown().transform((val, ctx) => {
      try {
        return parseFirebaseServiceAccountKey(val);
      } catch (error) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: error.message
        });
        return z.NEVER;
      }
    })
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV !== 'production') {
      return;
    }

    const secretChecks = [
      {
        field: 'JWT_ACCESS_SECRET',
        value: data.JWT_ACCESS_SECRET,
        devDefault: DEV_JWT_ACCESS_SECRET
      },
      {
        field: 'JWT_REFRESH_SECRET',
        value: data.JWT_REFRESH_SECRET,
        devDefault: DEV_JWT_REFRESH_SECRET
      }
    ];

    for (const { field, value, devDefault } of secretChecks) {
      if (value === devDefault) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [field],
          message: `${field} must be explicitly overridden with a strong secret in production`
        });
      } else if (value.length < MIN_PROD_JWT_SECRET_LENGTH) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [field],
          message: `${field} must be at least ${MIN_PROD_JWT_SECRET_LENGTH} characters in production`
        });
      }
    }

    if (data.JWT_ACCESS_SECRET === data.JWT_REFRESH_SECRET) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['JWT_REFRESH_SECRET'],
        message: 'JWT_REFRESH_SECRET must differ from JWT_ACCESS_SECRET in production'
      });
    }
  });

/**
 * Validates raw environment variables against the Zod schema.
 * @param {Record<string, unknown>} rawEnv
 */
export const validateEnv = (rawEnv = process.env) => envSchema.safeParse(rawEnv);

const parsedEnv = validateEnv(process.env);

if (!parsedEnv.success) {
  console.error('[Config Error] Invalid environment variables:');
  console.error(parsedEnv.error.format());
  process.exit(1);
}

export const config = {
  host: parsedEnv.data.HOST,
  port: parsedEnv.data.PORT,
  trustProxy: parsedEnv.data.TRUST_PROXY,
  nodeEnv: parsedEnv.data.NODE_ENV,
  mongodbUri: parsedEnv.data.MONGODB_URI,
  corsOrigin: parsedEnv.data.CORS_ORIGIN.join(','),
  corsOrigins: parsedEnv.data.CORS_ORIGIN,
  jwt: {
    accessSecret: parsedEnv.data.JWT_ACCESS_SECRET,
    accessExpiresIn: parsedEnv.data.JWT_ACCESS_EXPIRES_IN,
    refreshSecret: parsedEnv.data.JWT_REFRESH_SECRET,
    refreshExpiresIn: parsedEnv.data.JWT_REFRESH_EXPIRES_IN
  },
  initialAdmin: {
    email: parsedEnv.data.INITIAL_ADMIN_EMAIL,
    password: parsedEnv.data.INITIAL_ADMIN_PASSWORD
  },
  firebase: {
    serviceAccountKey: parsedEnv.data.FIREBASE_SERVICE_ACCOUNT_KEY
  }
};
