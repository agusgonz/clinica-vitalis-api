import { ApiError } from '../utils/apiError.js';
import { config } from '../config/env.js';
import { sanitizeLogText, sanitizeUrl } from './logger.middleware.js';

export const errorHandler = (err, req, res, next) => {
  let error = err;

  // If not an ApiError instance, normalize according to error type
  if (!(error instanceof ApiError)) {
    const statusCode = error.statusCode || (error.name === 'ValidationError' ? 400 : 500);
    const message = error.message || 'Internal server error';
    error = new ApiError(statusCode, message, error.errors || [], false);
  }

  const response = {
    status: error.status,
    statusCode: error.statusCode,
    message: error.message,
    ...(error.errors && error.errors.length > 0 && { errors: error.errors }),
    ...(config.nodeEnv === 'development' && { stack: err.stack })
  };

  if (error.statusCode >= 500) {
    console.error(`[Unhandled Error] ${sanitizeLogText(err.stack || err.message)}`);
  }

  res.status(error.statusCode).json(response);
};

export const notFoundHandler = (req, res, next) => {
  next(ApiError.notFound(`Route not found: ${req.method} ${sanitizeUrl(req.originalUrl)}`));
};
