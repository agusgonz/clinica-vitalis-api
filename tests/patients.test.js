import request from 'supertest';
import app from '../src/app.js';
import { connectDB, disconnectDB } from '../src/config/db.js';
import { Patient } from '../src/modules/patients/patient.model.js';
import { signAccessToken } from '../src/utils/jwt.js';
import { ROLES } from '../src/constants/roles.js';

describe('Test Suite: Patient Registry', () => {
  let isDBConnected = false;

  // Test tokens for RBAC validation
  const adminToken = signAccessToken({
    sub: 'admin_123',
    email: 'admin@vitalis.com',
    role: ROLES.ADMIN
  });

  const practitionerToken = signAccessToken({
    sub: 'medico_123',
    email: 'medico@vitalis.com',
    role: ROLES.PRACTITIONER
  });

  const patientToken = signAccessToken({
    sub: 'paciente_123',
    email: 'paciente@vitalis.com',
    role: ROLES.PATIENT
  });

  const samplePatient = {
    dni: '22334455',
    firstName: 'Valeria',
    lastName: 'Navarro',
    birthDate: '1992-08-14',
    gender: 'F',
    phone: '2614556677',
    address: 'Belgrano 789, Mendoza'
  };

  let createdPatientId = '';

  beforeAll(async () => {
    const conn = await connectDB();
    if (conn) {
      isDBConnected = true;
      await Patient.deleteMany({ dni: { $in: ['22334455', '33445566', '44556677'] } });
    }
  });

  afterAll(async () => {
    if (isDBConnected) {
      await Patient.deleteMany({ dni: { $in: ['22334455', '33445566', '44556677'] } });
      await disconnectDB();
    }
  });

  describe('1. Access Control and RBAC Authorization', () => {
    it('POST /api/v1/patients must reject unauthenticated requests with 401', async () => {
      const res = await request(app).post('/api/v1/patients').send(samplePatient);

      expect(res.status).toBe(401);
      expect(res.body.status).toBe('fail');
      expect(res.body.message).toContain('Authentication token not provided');
    });

    it('POST /api/v1/patients must reject requests with patient role with 403 Forbidden', async () => {
      const res = await request(app)
        .post('/api/v1/patients')
        .set('Authorization', `Bearer ${patientToken}`)
        .send(samplePatient);

      expect(res.status).toBe(403);
      expect(res.body.status).toBe('fail');
      expect(res.body.message).toContain('Forbidden access');
    });

    it('POST /api/v1/patients must reject requests with practitioner role with 403 Forbidden', async () => {
      const res = await request(app)
        .post('/api/v1/patients')
        .set('Authorization', `Bearer ${practitionerToken}`)
        .send(samplePatient);

      expect(res.status).toBe(403);
      expect(res.body.status).toBe('fail');
      expect(res.body.message).toContain('Forbidden access');
    });

    it('GET /api/v1/patients must reject requests with patient role with 403 Forbidden', async () => {
      const res = await request(app)
        .get('/api/v1/patients')
        .set('Authorization', `Bearer ${patientToken}`);

      expect(res.status).toBe(403);
      expect(res.body.status).toBe('fail');
    });

    it('PUT /api/v1/patients/:id must reject updates by practitioner with 403 Forbidden', async () => {
      const res = await request(app)
        .put('/api/v1/patients/507f1f77bcf86cd799439011')
        .set('Authorization', `Bearer ${practitionerToken}`)
        .send({ phone: '2619999999' });

      expect(res.status).toBe(403);
      expect(res.body.status).toBe('fail');
    });
  });

  describe('2. Declarative Validations with Zod', () => {
    it('POST /api/v1/patients must reject empty payload with 400', async () => {
      const res = await request(app)
        .post('/api/v1/patients')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({});

      expect(res.status).toBe(400);
      expect(res.body.status).toBe('fail');
      expect(res.body.message).toContain('Invalid input data');
      expect(Array.isArray(res.body.errors)).toBe(true);
    });

    it('POST /api/v1/patients must reject DNI with non-numeric characters or invalid length', async () => {
      const res = await request(app)
        .post('/api/v1/patients')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          ...samplePatient,
          dni: 'DNI_ALFA'
        });

      expect(res.status).toBe(400);
      const dniError = res.body.errors.find((e) => e.field === 'dni');
      expect(dniError).toBeDefined();
    });

    it('POST /api/v1/patients must reject invalid birthDate', async () => {
      const res = await request(app)
        .post('/api/v1/patients')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          ...samplePatient,
          birthDate: 'FECHA_INEXISTENTE'
        });

      expect(res.status).toBe(400);
      const birthDateError = res.body.errors.find((e) => e.field === 'birthDate');
      expect(birthDateError).toBeDefined();
    });

    it('GET /api/v1/patients/:id must reject an invalid MongoDB ID with 400', async () => {
      const res = await request(app)
        .get('/api/v1/patients/id_invalido_123')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(400);
      expect(res.body.errors.some((e) => e.field === 'id')).toBe(true);
    });

    it('PUT /api/v1/patients/:id must reject request without fields to update with 400', async () => {
      const res = await request(app)
        .put('/api/v1/patients/507f1f77bcf86cd799439011')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({});

      expect(res.status).toBe(400);
    });
  });

  describe('3. CRUD Operations and Registry Persistence (Integration)', () => {
    it('POST /api/v1/patients must allow registering a patient with administrative role (201)', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .post('/api/v1/patients')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(samplePatient);

      expect(res.status).toBe(201);
      expect(res.body.status).toBe('success');
      expect(res.body.data).toHaveProperty('_id');
      expect(res.body.data.dni).toBe(samplePatient.dni);
      expect(res.body.data.firstName).toBe(samplePatient.firstName);
      expect(res.body.data.lastName).toBe(samplePatient.lastName);
      expect(res.body.data.gender).toBe(samplePatient.gender);

      createdPatientId = res.body.data._id;
    });

    it('POST /api/v1/patients must return 409 Conflict if DNI already exists in registry', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .post('/api/v1/patients')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(samplePatient);

      expect(res.status).toBe(409);
      expect(res.body.status).toBe('fail');
      expect(res.body.message).toContain('A patient with the provided DNI is already registered');
    });

    it('GET /api/v1/patients must allow admin to query registry with pagination', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .get('/api/v1/patients?page=1&limit=5')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.meta).toHaveProperty('page', 1);
      expect(res.body.meta).toHaveProperty('limit', 5);
      expect(res.body.meta).toHaveProperty('total');
    });

    it('GET /api/v1/patients must allow practitioner role to query registry', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .get('/api/v1/patients')
        .set('Authorization', `Bearer ${practitionerToken}`);

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
      expect(Array.isArray(res.body.data)).toBe(true);
    });

    it('GET /api/v1/patients with ?search parameter must filter by lastName or DNI', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .get(`/api/v1/patients?search=${samplePatient.lastName}`)
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.data.length).toBeGreaterThanOrEqual(1);
      expect(res.body.data[0].lastName).toBe(samplePatient.lastName);
    });

    it('GET /api/v1/patients/:id must retrieve demographic record by ID', async () => {
      if (!isDBConnected || !createdPatientId) return;

      const res = await request(app)
        .get(`/api/v1/patients/${createdPatientId}`)
        .set('Authorization', `Bearer ${practitionerToken}`);

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
      expect(res.body.data._id).toBe(createdPatientId);
      expect(res.body.data.dni).toBe(samplePatient.dni);
    });

    it('GET /api/v1/patients/:id must respond 404 if patient does not exist', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .get('/api/v1/patients/507f1f77bcf86cd799439011')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(404);
      expect(res.body.status).toBe('fail');
      expect(res.body.message).toContain('Patient not found');
    });

    it('PUT /api/v1/patients/:id must update contact details with admin role (200)', async () => {
      if (!isDBConnected || !createdPatientId) return;

      const updatePayload = {
        phone: '2619998877',
        address: 'Calle Nueva 456, Mendoza'
      };

      const res = await request(app)
        .put(`/api/v1/patients/${createdPatientId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send(updatePayload);

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
      expect(res.body.data.phone).toBe(updatePayload.phone);
      expect(res.body.data.address).toBe(updatePayload.address);
    });
  });
});
