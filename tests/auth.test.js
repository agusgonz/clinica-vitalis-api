import express from 'express';
import request from 'supertest';
import app from '../src/app.js';
import { createAuthRateLimiter } from '../src/middlewares/rateLimit.middleware.js';
import { connectDB, disconnectDB } from '../src/config/db.js';
import { User } from '../src/modules/auth/user.model.js';
import { RefreshToken } from '../src/modules/auth/refreshToken.model.js';
import { Patient } from '../src/modules/patients/patient.model.js';
import { signAccessToken, verifyAccessToken } from '../src/utils/jwt.js';
import { authorizeRoles } from '../src/middlewares/rbac.middleware.js';
import { ROLES } from '../src/constants/roles.js';

describe('Test Suite: Authentication, JWT Security and RBAC Authorization', () => {
  let isDBConnected = false;

  beforeAll(async () => {
    const conn = await connectDB();
    if (conn) {
      isDBConnected = true;
      // Clean up previous test users and tokens
      await User.deleteMany({ email: /.*@vitalis\.com/ });
      await RefreshToken.deleteMany({});
      await Patient.deleteMany({ dni: '12345678' });
    }
  });

  afterAll(async () => {
    if (isDBConnected) {
      await User.deleteMany({ email: /.*@vitalis\.com/ });
      await RefreshToken.deleteMany({});
      await Patient.deleteMany({ dni: '12345678' });
      await disconnectDB();
    }
  });

  describe('1. Cryptographic Signature and Verification with JSON Web Tokens (Unit)', () => {
    it('Should correctly sign and verify a short-lived Access Token', () => {
      const payload = {
        sub: 'user_123',
        email: 'medico@vitalis.com',
        role: ROLES.PRACTITIONER
      };

      const token = signAccessToken(payload);
      expect(typeof token).toBe('string');
      expect(token.split('.').length).toBe(3);

      const decoded = verifyAccessToken(token);
      expect(decoded.sub).toBe('user_123');
      expect(decoded.role).toBe(ROLES.PRACTITIONER);
      expect(decoded.email).toBe('medico@vitalis.com');
    });

    it('Should fail when verifying a tampered or corrupt token', () => {
      const token = signAccessToken({ sub: 'user_123' });
      const corruptToken = token.slice(0, -5) + 'abcde';

      expect(() => verifyAccessToken(corruptToken)).toThrow();
    });
  });

  describe('2. Declarative Validations with Zod (Input Schemas)', () => {
    it('POST /api/v1/auth/register must reject request if required fields are missing', async () => {
      const res = await request(app).post('/api/v1/auth/register').send({});

      expect(res.status).toBe(400);
      expect(res.body.status).toBe('fail');
      expect(res.body.message).toContain('Invalid input data');
      expect(Array.isArray(res.body.errors)).toBe(true);
    });

    it('POST /api/v1/auth/register must reject password shorter than 8 characters', async () => {
      const res = await request(app).post('/api/v1/auth/register').send({
        email: 'test_short@vitalis.com',
        password: '123',
        dni: '12345678',
        firstName: 'Juan',
        lastName: 'Perez',
        birthDate: '1990-05-15',
        gender: 'M'
      });

      expect(res.status).toBe(400);
      const passError = res.body.errors.find((e) => e.field === 'password');
      expect(passError).toBeDefined();
    });

    it('POST /api/v1/auth/register must reject non-numeric or invalid DNI', async () => {
      const res = await request(app).post('/api/v1/auth/register').send({
        email: 'test_dni@vitalis.com',
        password: 'Password123!',
        dni: 'DNI_INVALIDO',
        firstName: 'Juan',
        lastName: 'Perez',
        birthDate: '1990-05-15',
        gender: 'M'
      });

      expect(res.status).toBe(400);
      const dniError = res.body.errors.find((e) => e.field === 'dni');
      expect(dniError).toBeDefined();
    });
  });

  describe('3. Registration, Login, Refresh Token and Logout Flows (Integration)', () => {
    const testPatient = {
      email: 'test_patient@vitalis.com',
      password: 'SecurePassword123!',
      dni: '12345678',
      firstName: 'Carlos',
      lastName: 'Santoro',
      birthDate: '1985-04-20',
      gender: 'M',
      phone: '1122334455',
      address: 'Av. Corrientes 1234'
    };

    let accessToken = '';
    let refreshToken = '';

    it('POST /api/v1/auth/register must register a patient successfully', async () => {
      if (!isDBConnected) return;

      const res = await request(app).post('/api/v1/auth/register').send(testPatient);

      expect(res.status).toBe(201);
      expect(res.body.status).toBe('success');
      expect(res.body.data).toHaveProperty('user');
      expect(res.body.data).toHaveProperty('tokens');
      expect(res.body.data.user.email).toBe(testPatient.email.toLowerCase());
      expect(res.body.data.user.role).toBe(ROLES.PATIENT);
      expect(res.body.data.tokens).toHaveProperty('accessToken');
      expect(res.body.data.tokens).toHaveProperty('refreshToken');

      // Do not expose password hash
      expect(res.body.data.user.password).toBeUndefined();

      accessToken = res.body.data.tokens.accessToken;
      refreshToken = res.body.data.tokens.refreshToken;
    });

    it('POST /api/v1/auth/register must return 409 if email already exists', async () => {
      if (!isDBConnected) return;

      const res = await request(app).post('/api/v1/auth/register').send(testPatient);

      expect(res.status).toBe(409);
      expect(res.body.status).toBe('fail');
      expect(res.body.message).toContain('Email is already registered');
    });

    it('POST /api/v1/auth/login must authenticate with correct credentials', async () => {
      if (!isDBConnected) return;

      const res = await request(app).post('/api/v1/auth/login').send({
        email: testPatient.email,
        password: testPatient.password
      });

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
      expect(res.body.data).toHaveProperty('tokens');
      expect(res.body.data.tokens).toHaveProperty('accessToken');
      expect(res.body.data.tokens).toHaveProperty('refreshToken');

      accessToken = res.body.data.tokens.accessToken;
      refreshToken = res.body.data.tokens.refreshToken;
    });

    it('POST /api/v1/auth/login must reject wrong password with 401', async () => {
      if (!isDBConnected) return;

      const res = await request(app).post('/api/v1/auth/login').send({
        email: testPatient.email,
        password: 'PasswordErronea999'
      });

      expect(res.status).toBe(401);
      expect(res.body.status).toBe('fail');
      expect(res.body.message).toContain('Invalid credentials');
    });

    it('GET /api/v1/auth/me must require Bearer authentication (401 if missing token)', async () => {
      const res = await request(app).get('/api/v1/auth/me');

      expect(res.status).toBe(401);
      expect(res.body.status).toBe('fail');
      expect(res.body.message).toContain('Authentication token not provided');
    });

    it('GET /api/v1/auth/me must respond with authenticated user profile', async () => {
      if (!isDBConnected || !accessToken) return;

      const res = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${accessToken}`);

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
      expect(res.body.data).toHaveProperty('email', testPatient.email.toLowerCase());
      expect(res.body.data).toHaveProperty('role', ROLES.PATIENT);
      expect(res.body.data).toHaveProperty('profile');
      expect(res.body.data.profile).toHaveProperty('dni', testPatient.dni);
    });

    it('POST /api/v1/auth/refresh must rotate the refresh token and issue new token pair', async () => {
      if (!isDBConnected || !refreshToken) return;

      const res = await request(app).post('/api/v1/auth/refresh').send({ refreshToken });

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
      expect(res.body.data).toHaveProperty('accessToken');
      expect(res.body.data).toHaveProperty('refreshToken');

      refreshToken = res.body.data.refreshToken;
    });

    it('POST /api/v1/auth/logout must revoke the active session', async () => {
      if (!isDBConnected || !refreshToken) return;

      const res = await request(app).post('/api/v1/auth/logout').send({ refreshToken });

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');

      // Attempting to refresh with the revoked token must fail with 401
      const refreshRes = await request(app).post('/api/v1/auth/refresh').send({ refreshToken });

      expect(refreshRes.status).toBe(401);
      expect(refreshRes.body.message).toContain('Revoked or expired refresh token');
    });
  });

  describe('4. Role-based Access Control Middleware (authorizeRoles)', () => {
    it('Should allow access if user role is authorized', () => {
      const middleware = authorizeRoles(ROLES.PATIENT, ROLES.ADMIN);
      const req = { user: { role: ROLES.PATIENT } };
      let called = false;
      let error = null;

      middleware(req, {}, (err) => {
        called = true;
        error = err;
      });

      expect(called).toBe(true);
      expect(error).toBeUndefined();
    });

    it('Should return ApiError 403 Forbidden if user role is not authorized', () => {
      const middleware = authorizeRoles(ROLES.ADMIN);
      const req = { user: { role: ROLES.PATIENT } };
      let error = null;

      middleware(req, {}, (err) => {
        error = err;
      });

      expect(error).toBeDefined();
      expect(error.statusCode).toBe(403);
      expect(error.message).toContain('Forbidden access');
    });

    it('Should return ApiError 401 if request has no authenticated user', () => {
      const middleware = authorizeRoles(ROLES.PATIENT);
      const req = {};
      let error = null;

      middleware(req, {}, (err) => {
        error = err;
      });

      expect(error).toBeDefined();
      expect(error.statusCode).toBe(401);
    });
  });

  describe('5. Authentication Rate Limiting Middleware', () => {
    it('Should allow requests under threshold and respond 429 when limit is exceeded', async () => {
      const testApp = express();
      testApp.post(
        '/limited-login',
        createAuthRateLimiter({ windowMs: 60 * 1000, limit: 2, skip: () => false }),
        (req, res) => res.status(200).json({ ok: true })
      );

      const first = await request(testApp).post('/limited-login');
      const second = await request(testApp).post('/limited-login');
      const third = await request(testApp).post('/limited-login');

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(third.status).toBe(429);
      expect(third.body).toEqual({
        status: 'fail',
        statusCode: 429,
        message: 'Too many authentication requests, please try again later'
      });
    });
  });
});
