import { ApiError } from '../utils/apiError.js';

/**
 * Middleware to validate Zod schemas on HTTP requests
 * @param {import('zod').ZodSchema} schema - Zod schema containing { body, params, query }
 */
export const validate = (schema) => {
  const validatorMiddleware = (req, res, next) => {
    try {
      const parsed = schema.parse({
        body: req.body,
        query: req.query,
        params: req.params
      });

      if (parsed.body !== undefined) req.body = parsed.body;
      if (parsed.query !== undefined) req.query = parsed.query;
      if (parsed.params !== undefined) req.params = parsed.params;

      next();
    } catch (error) {
      if (error.errors) {
        const details = error.errors.map((err) => ({
          field: err.path.slice(1).join('.'),
          message: err.message
        }));
        return next(new ApiError(400, 'Invalid input data', details));
      }
      next(error);
    }
  };

  validatorMiddleware.zodSchema = schema;
  return validatorMiddleware;
};
