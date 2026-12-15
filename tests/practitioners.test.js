import request from 'supertest';
import app from '../src/app.js';
import { connectDB, disconnectDB } from '../src/config/db.js';
import { Practitioner } from '../src/modules/practitioners/practitioner.model.js';
import { User } from '../src/modules/auth/user.model.js';
import { signAccessToken } from '../src/utils/jwt.js';
import { ROLES } from '../src/constants/roles.js';

describe('Test Suite: Healthcare Practitioners and User Linking', () => {
  let isDBConnected = false;

  // Test tokens for RBAC validation
  const adminToken = signAccessToken({
    sub: 'admin_test_prof',
    email: 'admin.prof@vitalis-test.com',
    role: ROLES.ADMIN
  });

  const practitionerToken = signAccessToken({
    sub: 'medico_test_prof',
    email: 'medico.prof@vitalis-test.com',
    role: ROLES.PRACTITIONER
  });

  const patientToken = signAccessToken({
    sub: 'paciente_test_prof',
    email: 'paciente.prof@vitalis-test.com',
    role: ROLES.PATIENT
  });

  const sampleDoctor = {
    email: 'dr.favaloro.test@vitalis-test.com',
    password: 'DoctorPassword123!',
    licenseNumber: 'MN-45678',
    firstName: 'René',
    lastName: 'Favaloro',
    specialties: ['Cardiology'],
    isActive: true
  };

  const sampleDoctor2 = {
    email: 'dra.grierson.test@vitalis-test.com',
    password: 'DoctorPassword123!',
    licenseNumber: 'MN-11223',
    firstName: 'Cecilia',
    lastName: 'Grierson',
    specialties: ['Obstetrics', 'General Medicine'],
    isActive: true
  };

  let createdDoctorId = '';

  beforeAll(async () => {
    const conn = await connectDB();
    if (conn) {
      isDBConnected = true;
      await User.deleteMany({ email: /.*@vitalis-test\.com/ });
      await Practitioner.deleteMany({
        licenseNumber: { $in: ['MN-45678', 'MN-11223', 'MN-9999'] }
      });
    }
  });

  afterAll(async () => {
    if (isDBConnected) {
      await User.deleteMany({ email: /.*@vitalis-test\.com/ });
      await Practitioner.deleteMany({
        licenseNumber: { $in: ['MN-45678', 'MN-11223', 'MN-9999'] }
      });
      await disconnectDB();
    }
  });

  describe('1. Access Control and RBAC Authorization', () => {
    it('POST /api/v1/practitioners must reject unauthenticated requests with 401', async () => {
      const res = await request(app).post('/api/v1/practitioners').send(sampleDoctor);

      expect(res.status).toBe(401);
      expect(res.body.status).toBe('fail');
      expect(res.body.message).toContain('Authentication token not provided');
    });

    it('POST /api/v1/practitioners must reject requests with patient role with 403 Forbidden', async () => {
      const res = await request(app)
        .post('/api/v1/practitioners')
        .set('Authorization', `Bearer ${patientToken}`)
        .send(sampleDoctor);

      expect(res.status).toBe(403);
      expect(res.body.status).toBe('fail');
      expect(res.body.message).toContain('Forbidden access');
    });

    it('POST /api/v1/practitioners must reject requests with practitioner role with 403 Forbidden', async () => {
      const res = await request(app)
        .post('/api/v1/practitioners')
        .set('Authorization', `Bearer ${practitionerToken}`)
        .send(sampleDoctor);

      expect(res.status).toBe(403);
      expect(res.body.status).toBe('fail');
      expect(res.body.message).toContain('Forbidden access');
    });

    it('PUT /api/v1/practitioners/:id must reject updates by patient with 403 Forbidden', async () => {
      const res = await request(app)
        .put('/api/v1/practitioners/507f1f77bcf86cd799439011')
        .set('Authorization', `Bearer ${patientToken}`)
        .send({ specialties: ['Pediatrics'] });

      expect(res.status).toBe(403);
      expect(res.body.status).toBe('fail');
    });

    it('PUT /api/v1/practitioners/:id must reject self-updates by practitioner with 403 Forbidden', async () => {
      const res = await request(app)
        .put('/api/v1/practitioners/507f1f77bcf86cd799439011')
        .set('Authorization', `Bearer ${practitionerToken}`)
        .send({ specialties: ['Pediatrics'] });

      expect(res.status).toBe(403);
      expect(res.body.status).toBe('fail');
    });
  });

  describe('2. Declarative Validations with Zod', () => {
    it('POST /api/v1/practitioners must reject empty payload with 400', async () => {
      const res = await request(app)
        .post('/api/v1/practitioners')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({});

      expect(res.status).toBe(400);
      expect(res.body.status).toBe('fail');
      expect(res.body.message).toContain('Invalid input data');
      expect(Array.isArray(res.body.errors)).toBe(true);
    });

    it('POST /api/v1/practitioners must reject licenseNumber without minimum length or invalid format', async () => {
      const res = await request(app)
        .post('/api/v1/practitioners')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          ...sampleDoctor,
          licenseNumber: 'M'
        });

      expect(res.status).toBe(400);
      const licenseError = res.body.errors.find((e) => e.field === 'licenseNumber');
      expect(licenseError).toBeDefined();
    });

    it('POST /api/v1/practitioners must reject specialties if array is empty', async () => {
      const res = await request(app)
        .post('/api/v1/practitioners')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          ...sampleDoctor,
          specialties: []
        });

      expect(res.status).toBe(400);
      const specialtyError = res.body.errors.find((e) => e.field === 'specialties');
      expect(specialtyError).toBeDefined();
    });

    it('GET /api/v1/practitioners/:id must reject an invalid MongoDB ID with 400', async () => {
      const res = await request(app)
        .get('/api/v1/practitioners/id_invalido_456')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(400);
      expect(res.body.errors.some((e) => e.field === 'id')).toBe(true);
    });

    it('PUT /api/v1/practitioners/:id must reject request without fields to update with 400', async () => {
      const res = await request(app)
        .put('/api/v1/practitioners/507f1f77bcf86cd799439011')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({});

      expect(res.status).toBe(400);
    });
  });

  describe('3. CRUD Operations and User Linking (Integration)', () => {
    it('POST /api/v1/practitioners must register practitioner and system user (201)', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .post('/api/v1/practitioners')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(sampleDoctor);

      expect(res.status).toBe(201);
      expect(res.body.status).toBe('success');
      expect(res.body.data).toHaveProperty('practitioner');
      expect(res.body.data).toHaveProperty('user');

      // Verify practitioner fields
      const prof = res.body.data.practitioner;
      expect(prof.licenseNumber).toBe(sampleDoctor.licenseNumber);
      expect(prof.firstName).toBe(sampleDoctor.firstName);
      expect(prof.lastName).toBe(sampleDoctor.lastName);
      expect(prof.specialties).toEqual(expect.arrayContaining(['Cardiology']));
      expect(prof.isActive).toBe(true);

      // Verify associated user
      const user = res.body.data.user;
      expect(user.email).toBe(sampleDoctor.email);
      expect(user.role).toBe(ROLES.PRACTITIONER);
      expect(user.password).toBeUndefined(); // Security: do not expose hash

      createdDoctorId = prof._id;

      // Verify database linking
      const dbUser = await User.findById(user.id);
      expect(dbUser.profileId.toString()).toBe(prof._id.toString());
      expect(dbUser.profileModel).toBe('Practitioner');
    });

    it('POST /api/v1/practitioners must register second practitioner for filter tests (201)', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .post('/api/v1/practitioners')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(sampleDoctor2);

      expect(res.status).toBe(201);
    });

    it('POST /api/v1/practitioners must return 409 if email already exists', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .post('/api/v1/practitioners')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          ...sampleDoctor,
          licenseNumber: 'MN-9999'
        });

      expect(res.status).toBe(409);
      expect(res.body.status).toBe('fail');
      expect(res.body.message).toContain('Email is already registered');
    });

    it('POST /api/v1/practitioners must return 409 if licenseNumber already exists', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .post('/api/v1/practitioners')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          ...sampleDoctor,
          email: 'otro.email@vitalis-test.com'
        });

      expect(res.status).toBe(409);
      expect(res.body.status).toBe('fail');
      expect(res.body.message).toContain(
        'A practitioner with the provided license number is already registered'
      );
    });

    it('GET /api/v1/practitioners must list practitioners with pagination', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .get('/api/v1/practitioners?page=1&limit=5')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.meta).toHaveProperty('page', 1);
      expect(res.body.meta).toHaveProperty('limit', 5);
      expect(res.body.meta).toHaveProperty('total');
      expect(res.body.data.length).toBeGreaterThanOrEqual(2);
    });

    it('GET /api/v1/practitioners must allow patient role users to query catalog', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .get('/api/v1/practitioners')
        .set('Authorization', `Bearer ${patientToken}`);

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
    });

    it('GET /api/v1/practitioners with ?specialty must filter practitioners by specialty', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .get('/api/v1/practitioners?specialty=Cardiology')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.data.length).toBeGreaterThanOrEqual(1);
      expect(res.body.data.every((doc) => doc.specialties.includes('Cardiology'))).toBe(true);
    });

    it('GET /api/v1/practitioners with ?search must filter by firstName, lastName or licenseNumber', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .get(`/api/v1/practitioners?search=${sampleDoctor.lastName}`)
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.data.length).toBeGreaterThanOrEqual(1);
      expect(res.body.data[0].lastName).toBe(sampleDoctor.lastName);
    });

    it('GET /api/v1/practitioners/:id must retrieve practitioner profile with populated user', async () => {
      if (!isDBConnected || !createdDoctorId) return;

      const res = await request(app)
        .get(`/api/v1/practitioners/${createdDoctorId}`)
        .set('Authorization', `Bearer ${practitionerToken}`);

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
      expect(res.body.data._id).toBe(createdDoctorId);
      expect(res.body.data.licenseNumber).toBe(sampleDoctor.licenseNumber);
      expect(res.body.data).toHaveProperty('userId');
      expect(res.body.data.userId.email).toBe(sampleDoctor.email);
    });

    it('GET /api/v1/practitioners/:id must respond 404 if practitioner does not exist', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .get('/api/v1/practitioners/507f1f77bcf86cd799439011')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(404);
      expect(res.body.status).toBe('fail');
      expect(res.body.message).toContain('Practitioner not found');
    });

    it('PUT /api/v1/practitioners/:id must allow updating specialties and disabling (isActive: false)', async () => {
      if (!isDBConnected || !createdDoctorId) return;

      const updatePayload = {
        specialties: ['Cardiology', 'Electrocardiography'],
        isActive: false
      };

      const res = await request(app)
        .put(`/api/v1/practitioners/${createdDoctorId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send(updatePayload);

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
      expect(res.body.data.specialties).toEqual(expect.arrayContaining(['Electrocardiography']));
      expect(res.body.data.isActive).toBe(false);

      // Synchronization: access user must also be deactivated
      const doctorDoc = await Practitioner.findById(createdDoctorId);
      const userDoc = await User.findById(doctorDoc.userId);
      expect(userDoc.isActive).toBe(false);
    });

    it('PUT /api/v1/practitioners/:id must return 409 if attempting to change to license already in use', async () => {
      if (!isDBConnected || !createdDoctorId) return;

      const res = await request(app)
        .put(`/api/v1/practitioners/${createdDoctorId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          licenseNumber: sampleDoctor2.licenseNumber
        });

      expect(res.status).toBe(409);
      expect(res.body.status).toBe('fail');
      expect(res.body.message).toContain(
        'Another practitioner is already registered with the provided license number'
      );
    });
  });
});
