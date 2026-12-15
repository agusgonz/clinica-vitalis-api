import fs from 'fs';
import path from 'path';
import request from 'supertest';
import app from '../src/app.js';
import { config } from '../src/config/env.js';
import { connectDB, disconnectDB, getDBStatus } from '../src/config/db.js';

const SWAGGER_SPEC_PATH = path.resolve(
  new URL('.', import.meta.url).pathname,
  '..',
  'src',
  'docs',
  'swagger.json'
);

describe('Test Suite: Health Endpoint and Base Routes', () => {
  let isDBConnected = false;

  beforeAll(async () => {
    const conn = await connectDB();
    if (conn) {
      isDBConnected = true;
    } else {
      console.warn('⚠️ MongoDB not connected; running offline/in-memory checks.');
    }
  });

  afterAll(async () => {
    await disconnectDB();
  });

  it('GET /health should respond 200 OK with shallow ApiResponse payload without requiring Origin', async () => {
    const res = await request(app).get('/health');

    expect(res.status).toBe(200);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.body).toHaveProperty('status', 'success');
    expect(res.body).toHaveProperty('statusCode', 200);
    expect(res.body).toHaveProperty('message', 'Service is healthy');
    expect(res.body).toHaveProperty('data');
    expect(res.body.data).toMatchObject({
      status: 'ok',
      service: 'Clinica Vitalis Backend API'
    });
    expect(res.body.data.uptime).toMatch(/^\d+s$/);
    expect(Number.isNaN(Date.parse(res.body.data.timestamp))).toBe(false);
    expect(res.body.data).not.toHaveProperty('database');
  });

  it('GET /health should respond 200 OK immediately even when MongoDB is disconnected', async () => {
    await disconnectDB();
    expect(getDBStatus()).toBe('disconnected');

    try {
      const res = await request(app).get('/health');

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('status', 'success');
      expect(res.body.data).toMatchObject({
        status: 'ok',
        service: 'Clinica Vitalis Backend API'
      });
    } finally {
      if (isDBConnected) {
        await connectDB();
      }
    }
  });

  it('GET /api/v1/health should respond 200 OK and valid service structure with connected DB', async () => {
    const res = await request(app).get('/api/v1/health');

    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('status', 'success');
    expect(res.body).toHaveProperty('statusCode', 200);
    expect(res.body).toHaveProperty('data');
    expect(res.body.data).toHaveProperty('uptime');
    expect(res.body.data).toHaveProperty('service', 'Clinica Vitalis Backend API');
    expect(res.body.data).toHaveProperty('database');
  });

  it('GET /api/v1/non-existent-route should respond 404 Not Found with ApiError format', async () => {
    const res = await request(app).get('/api/v1/non-existent-route');

    expect(res.status).toBe(404);
    expect(res.body).toHaveProperty('status', 'fail');
    expect(res.body).toHaveProperty('statusCode', 404);
    expect(res.body).toHaveProperty('message');
    expect(res.body.message).toContain('Route not found');
  });

  it('GET /api/docs/ should serve the Swagger UI interface', async () => {
    const res = await request(app).get('/api/docs/');

    // Swagger UI can return 200 or redirect based on trailing slash
    expect([200, 301, 302]).toContain(res.status);
  });

  it('POST JSON payloads exceeding 100kb limit should be rejected with 413 Payload Too Large', async () => {
    const oversized = 'x'.repeat(120 * 1024);
    const res = await request(app)
      .post('/api/v1/auth/login')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ email: 'a@b.com', password: oversized }));

    expect(res.status).toBe(413);
  });

  it('ALB Target Group probes (GET /health, GET /health/, HEAD /health with ELB-HealthChecker/2.0) must return 200 even with restricted CORS_ORIGIN', async () => {
    const originalCorsOrigin = config.corsOrigin;
    config.corsOrigin = 'https://app.vitalis.com,https://admin.vitalis.com';

    try {
      for (const pathVariant of ['/health', '/health/']) {
        const res = await request(app).get(pathVariant).set('User-Agent', 'ELB-HealthChecker/2.0');

        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({
          status: 'success',
          statusCode: 200,
          data: {
            status: 'ok',
            service: 'Clinica Vitalis Backend API'
          }
        });
      }

      const headRes = await request(app).head('/health').set('User-Agent', 'ELB-HealthChecker/2.0');
      expect(headRes.status).toBe(200);
    } finally {
      config.corsOrigin = originalCorsOrigin;
    }
  });

  it('Swagger OpenAPI spec must declare relative /api/v1 server URL and serve /api/docs/ under HTTPS ALB headers', async () => {
    const swaggerSpec = JSON.parse(fs.readFileSync(SWAGGER_SPEC_PATH, 'utf-8'));

    expect(Array.isArray(swaggerSpec.servers)).toBe(true);
    expect(swaggerSpec.servers[0]?.url).toBe('/api/v1');
    expect(swaggerSpec.servers[0]?.url).not.toMatch(/^http:\/\/localhost/i);

    const res = await request(app)
      .get('/api/docs/')
      .set('Host', 'api.vitalis.com')
      .set('X-Forwarded-Proto', 'https')
      .set('X-Forwarded-Port', '443');

    expect([200, 301, 302]).toContain(res.status);
  });
});
