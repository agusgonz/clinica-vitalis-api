import request from 'supertest';
import app from '../src/app.js';
import v1Routes from '../src/routes/index.js';
import { signAccessToken } from '../src/utils/jwt.js';
import { ROLES } from '../src/constants/roles.js';

const extractMountedRoutes = (rootRouter) => {
  const routes = [];

  for (const layer of rootRouter.stack) {
    if (!layer.handle || !layer.handle.stack) continue;

    const prefixMatch = layer.regexp.toString().match(/\\\/([a-z0-9-]+)\\\//i);
    const prefix = prefixMatch ? `/${prefixMatch[1]}` : '';

    for (const subLayer of layer.handle.stack) {
      if (!subLayer.route || subLayer.route.methods._all) continue;

      const subPath = subLayer.route.path === '/' ? '' : subLayer.route.path;
      const fullPath = `${prefix}${subPath}`;
      const methods = Object.keys(subLayer.route.methods).filter((m) => subLayer.route.methods[m]);

      for (const method of methods) {
        routes.push(`${method.toUpperCase()} ${fullPath}`);
      }
    }
  }

  return routes.sort();
};

describe('Unit & Integration - English REST API Routes', () => {
  const dummyToken = signAccessToken({
    sub: '507f1f77bcf86cd799439011',
    email: 'routes-test@vitalis.com',
    role: ROLES.ADMIN
  });

  it('the /api/v1 router should expose the exact 32 English REST endpoints', () => {
    const mountedRoutes = extractMountedRoutes(v1Routes);
    const expectedRoutes = [
      'GET /appointments',
      'GET /appointments/my',
      'PATCH /appointments/:id',
      'PATCH /appointments/:id/cancel',
      'POST /appointments',
      'GET /auth/me',
      'POST /auth/login',
      'POST /auth/logout',
      'POST /auth/refresh',
      'POST /auth/register',
      'GET /availability',
      'GET /encounters',
      'POST /encounters',
      'POST /encounters/:id/soap',
      'POST /encounters/:id/vitals',
      'GET /health',
      'DELETE /notifications/fcm-token',
      'POST /notifications/fcm-token',
      'GET /patients',
      'GET /patients/:id',
      'GET /patients/:id/medical-problems',
      'GET /patients/me/medical-history',
      'POST /patients',
      'POST /patients/:id/medical-problems',
      'PUT /patients/:id',
      'GET /practitioners',
      'GET /practitioners/:id',
      'GET /practitioners/:id/availability',
      'GET /practitioners/me/appointments',
      'POST /practitioners',
      'POST /practitioners/:id/availability',
      'PUT /practitioners/:id'
    ].sort();

    expect(mountedRoutes).toEqual(expectedRoutes);
  });

  it('legacy Spanish routes should return 404 Not Found', async () => {
    const legacyPrefixes = [
      { method: 'get', path: '/api/v1/pacientes' },
      { method: 'get', path: '/api/v1/usuarios-salud' },
      { method: 'get', path: '/api/v1/disponibilidad' },
      { method: 'get', path: '/api/v1/citas' },
      { method: 'get', path: '/api/v1/encuentros' }
    ];

    for (const { method, path } of legacyPrefixes) {
      const res = await request(app)[method](path);
      expect(res.statusCode).toBe(404);
    }

    const legacySubpaths = [
      { method: 'get', path: '/api/v1/patients/me/historial-clinico' },
      { method: 'post', path: '/api/v1/patients/507f1f77bcf86cd799439011/problemas-medicos' },
      { method: 'get', path: '/api/v1/practitioners/507f1f77bcf86cd799439011/disponibilidad' },
      { method: 'get', path: '/api/v1/appointments/mias' },
      { method: 'patch', path: '/api/v1/appointments/507f1f77bcf86cd799439011/cancelar' }
    ];

    for (const { method, path } of legacySubpaths) {
      const res = await request(app)[method](path).set('Authorization', `Bearer ${dummyToken}`);
      expect(res.statusCode).toBe(404);
    }
  });

  it('new protected English routes should be mounted and require authentication (401)', async () => {
    const protectedPaths = [
      { method: 'get', path: '/api/v1/patients' },
      { method: 'get', path: '/api/v1/patients/me/medical-history' },
      { method: 'post', path: '/api/v1/patients/507f1f77bcf86cd799439011/medical-problems' },
      { method: 'get', path: '/api/v1/practitioners' },
      { method: 'get', path: '/api/v1/practitioners/me/appointments' },
      { method: 'get', path: '/api/v1/practitioners/507f1f77bcf86cd799439011/availability' },
      { method: 'get', path: '/api/v1/appointments/my' },
      { method: 'patch', path: '/api/v1/appointments/507f1f77bcf86cd799439011/cancel' },
      { method: 'get', path: '/api/v1/encounters' },
      { method: 'post', path: '/api/v1/notifications/fcm-token' },
      { method: 'delete', path: '/api/v1/notifications/fcm-token' }
    ];

    for (const { method, path } of protectedPaths) {
      const res = await request(app)[method](path);
      expect(res.statusCode).toBe(401);
    }
  });
});
