import express from 'express';
import cors from 'cors';
import fs from 'fs';
import helmet from 'helmet';
import swaggerUi from 'swagger-ui-express';
import { config } from './config/env.js';
import { corsOptions } from './config/cors.js';
import { requestLogger } from './middlewares/logger.middleware.js';
import { errorHandler, notFoundHandler } from './middlewares/error.middleware.js';
import { ApiResponse } from './utils/apiResponse.js';
import v1Routes from './routes/index.js';

// Load Swagger/OpenAPI documentation
const swaggerDocument = JSON.parse(
  fs.readFileSync(new URL('./docs/swagger.json', import.meta.url), 'utf-8')
);

const defaultHelmet = helmet();
const swaggerHelmet = helmet({ contentSecurityPolicy: false });

/**
 * Builds and configures the Express application instance.
 * @returns {import('express').Express}
 */
export const createApp = () => {
  const app = express();

  // Trust reverse proxy headers (X-Forwarded-For / X-Forwarded-Proto) from AWS Application Load Balancer (ALB)
  app.set('trust proxy', config.trustProxy);

  // Security headers (allow Swagger UI inline scripts/styles on /api/docs)
  app.use((req, res, next) =>
    req.path.startsWith('/api/docs') ? swaggerHelmet(req, res, next) : defaultHelmet(req, res, next)
  );

  // Global middlewares
  app.use(cors(corsOptions));
  app.use(express.json({ limit: '100kb' }));
  app.use(express.urlencoded({ extended: true, limit: '100kb' }));
  app.use(requestLogger);

  // Lightweight root health check probe for AWS ALB Target Groups (no database dependency)
  app.get('/health', (req, res) => {
    return ApiResponse.success(
      res,
      {
        status: 'ok',
        service: 'Clinica Vitalis Backend API',
        uptime: `${Math.floor(process.uptime())}s`,
        timestamp: new Date().toISOString()
      },
      'Service is healthy'
    );
  });

  // Swagger/OpenAPI UI
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(swaggerDocument));

  // API routes
  app.use('/api/v1', v1Routes);

  // Not-found and global error handlers
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
};

const app = createApp();

export default app;
