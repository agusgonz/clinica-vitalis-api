import request from 'supertest';
import app from '../src/app.js';
import { connectDB, disconnectDB } from '../src/config/db.js';
import { Practitioner } from '../src/modules/practitioners/practitioner.model.js';
import { User } from '../src/modules/auth/user.model.js';
import { Schedule } from '../src/modules/schedules/schedule.model.js';
import { Appointment } from '../src/modules/appointments/appointment.model.js';
import { Patient } from '../src/modules/patients/patient.model.js';
import { signAccessToken } from '../src/utils/jwt.js';
import { ROLES } from '../src/constants/roles.js';
import { APPOINTMENT_STATUS } from '../src/constants/appointmentStatus.js';

describe('Test Suite: Medical Schedules and Availability', () => {
  let isDBConnected = false;

  // Test tokens for RBAC validation
  const adminToken = signAccessToken({
    sub: 'admin_test_agenda',
    email: 'admin.agenda@vitalis-test.com',
    role: ROLES.ADMIN
  });

  const practitionerToken = signAccessToken({
    sub: 'medico_test_agenda',
    email: 'medico.agenda@vitalis-test.com',
    role: ROLES.PRACTITIONER
  });

  const patientToken = signAccessToken({
    sub: 'paciente_test_agenda',
    email: 'paciente.agenda@vitalis-test.com',
    role: ROLES.PATIENT
  });

  let doctorAId = '';
  let doctorBId = '';
  let inactiveDoctorId = '';
  let testPatientId = '';

  beforeAll(async () => {
    const conn = await connectDB();
    if (conn) {
      isDBConnected = true;

      // Clean up previous test data
      await User.deleteMany({ email: /.*@vitalis-agenda-test\.com/ });
      await Practitioner.deleteMany({
        licenseNumber: { $in: ['MN-AGENDA-1', 'MN-AGENDA-2', 'MN-AGENDA-INACTIVO'] }
      });
      await Patient.deleteMany({ dni: '99887766' });
      await Schedule.deleteMany({});
      await Appointment.deleteMany({});

      // Create test doctors
      const userA = await User.create({
        email: 'doctorA@vitalis-agenda-test.com',
        password: 'PasswordSegura123!',
        role: ROLES.PRACTITIONER
      });
      const doctorA = await Practitioner.create({
        userId: userA._id,
        licenseNumber: 'MN-AGENDA-1',
        firstName: 'Doctor',
        lastName: 'Alfa',
        specialties: ['Cardiology', 'General Medicine'],
        isActive: true
      });
      doctorAId = doctorA._id.toString();

      const userB = await User.create({
        email: 'doctorB@vitalis-agenda-test.com',
        password: 'PasswordSegura123!',
        role: ROLES.PRACTITIONER
      });
      const doctorB = await Practitioner.create({
        userId: userB._id,
        licenseNumber: 'MN-AGENDA-2',
        firstName: 'Doctora',
        lastName: 'Beta',
        specialties: ['Pediatrics'],
        isActive: true
      });
      doctorBId = doctorB._id.toString();

      const userInactive = await User.create({
        email: 'doctorInactive@vitalis-agenda-test.com',
        password: 'PasswordSegura123!',
        role: ROLES.PRACTITIONER,
        isActive: false
      });
      const doctorInactive = await Practitioner.create({
        userId: userInactive._id,
        licenseNumber: 'MN-AGENDA-INACTIVO',
        firstName: 'Doctor',
        lastName: 'Inactivo',
        specialties: ['Dermatology'],
        isActive: false
      });
      inactiveDoctorId = doctorInactive._id.toString();

      // Create test patient
      const patient = await Patient.create({
        dni: '99887766',
        firstName: 'Paciente',
        lastName: 'Agenda',
        birthDate: new Date('1995-05-10'),
        gender: 'M',
        phone: '2610001122'
      });
      testPatientId = patient._id.toString();
    }
  });

  afterAll(async () => {
    if (isDBConnected) {
      await User.deleteMany({ email: /.*@vitalis-agenda-test\.com/ });
      await Practitioner.deleteMany({
        licenseNumber: { $in: ['MN-AGENDA-1', 'MN-AGENDA-2', 'MN-AGENDA-INACTIVO'] }
      });
      await Patient.deleteMany({ dni: '99887766' });
      await Schedule.deleteMany({});
      await Appointment.deleteMany({});
      await disconnectDB();
    }
  });

  describe('1. Access Control and RBAC Authorization', () => {
    it('POST /api/v1/practitioners/:id/availability must reject unauthenticated requests with 401', async () => {
      const res = await request(app)
        .post('/api/v1/practitioners/507f1f77bcf86cd799439011/availability')
        .send({
          dayOfWeek: 1,
          startTime: '08:00',
          endTime: '12:00',
          office: 'Office 101'
        });

      expect(res.status).toBe(401);
      expect(res.body.status).toBe('fail');
      expect(res.body.message).toContain('Authentication token not provided');
    });

    it('POST /api/v1/practitioners/:id/availability must reject requests with patient role with 403 Forbidden', async () => {
      const res = await request(app)
        .post('/api/v1/practitioners/507f1f77bcf86cd799439011/availability')
        .set('Authorization', `Bearer ${patientToken}`)
        .send({
          dayOfWeek: 1,
          startTime: '08:00',
          endTime: '12:00',
          office: 'Office 101'
        });

      expect(res.status).toBe(403);
      expect(res.body.status).toBe('fail');
      expect(res.body.message).toContain('Forbidden access');
    });

    it('POST /api/v1/practitioners/:id/availability must reject requests with practitioner role with 403 Forbidden', async () => {
      const res = await request(app)
        .post('/api/v1/practitioners/507f1f77bcf86cd799439011/availability')
        .set('Authorization', `Bearer ${practitionerToken}`)
        .send({
          dayOfWeek: 1,
          startTime: '08:00',
          endTime: '12:00',
          office: 'Office 101'
        });

      expect(res.status).toBe(403);
      expect(res.body.status).toBe('fail');
      expect(res.body.message).toContain('Forbidden access');
    });

    it('GET /api/v1/availability must allow public access without token (200)', async () => {
      if (!isDBConnected) return;

      const res = await request(app).get(
        `/api/v1/availability?practitionerId=${doctorAId}&date=2026-11-09`
      );

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
    });

    it('GET /api/v1/availability must respond correctly if authenticated token is sent (200)', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .get(`/api/v1/availability?practitionerId=${doctorAId}&date=2026-11-09`)
        .set('Authorization', `Bearer ${patientToken}`);

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
    });
  });

  describe('2. Declarative Validations with Zod', () => {
    it('POST /api/v1/practitioners/:id/availability must reject invalid practitioner ID with 400', async () => {
      const res = await request(app)
        .post('/api/v1/practitioners/id_invalido_abc/availability')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          dayOfWeek: 1,
          startTime: '08:00',
          endTime: '12:00',
          office: 'Office 101'
        });

      expect(res.status).toBe(400);
      expect(res.body.errors.some((e) => e.field === 'id')).toBe(true);
    });

    it('POST /api/v1/practitioners/:id/availability must reject empty payload with 400', async () => {
      const res = await request(app)
        .post('/api/v1/practitioners/507f1f77bcf86cd799439011/availability')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({});

      expect(res.status).toBe(400);
      expect(res.body.status).toBe('fail');
    });

    it('POST /api/v1/practitioners/:id/availability must reject dayOfWeek less than 0 or greater than 6', async () => {
      const res = await request(app)
        .post('/api/v1/practitioners/507f1f77bcf86cd799439011/availability')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          dayOfWeek: 7,
          startTime: '08:00',
          endTime: '12:00',
          office: 'Office 101'
        });

      expect(res.status).toBe(400);
      expect(res.body.errors.some((e) => e.field.includes('dayOfWeek'))).toBe(true);
    });

    it('POST /api/v1/practitioners/:id/availability must reject invalid format for startTime or endTime', async () => {
      const res = await request(app)
        .post('/api/v1/practitioners/507f1f77bcf86cd799439011/availability')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          dayOfWeek: 1,
          startTime: '25:99',
          endTime: '12:00',
          office: 'Office 101'
        });

      expect(res.status).toBe(400);
      expect(res.body.errors.some((e) => e.field.includes('startTime'))).toBe(true);
    });

    it('POST /api/v1/practitioners/:id/availability must reject startTime >= endTime', async () => {
      const res = await request(app)
        .post('/api/v1/practitioners/507f1f77bcf86cd799439011/availability')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          dayOfWeek: 1,
          startTime: '14:00',
          endTime: '10:00',
          office: 'Office 101'
        });

      expect(res.status).toBe(400);
      expect(
        res.body.errors.some((e) => e.message.includes('Start time must be before end time'))
      ).toBe(true);
    });

    it('POST /api/v1/practitioners/:id/availability must reject interval smaller than slotDurationMinutes', async () => {
      const res = await request(app)
        .post('/api/v1/practitioners/507f1f77bcf86cd799439011/availability')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          dayOfWeek: 1,
          startTime: '08:00',
          endTime: '08:15',
          slotDurationMinutes: 30,
          office: 'Office 101'
        });

      expect(res.status).toBe(400);
      expect(res.body.errors.some((e) => e.message.includes('slot duration'))).toBe(true);
    });

    it('GET /api/v1/availability must reject invalid date format with 400', async () => {
      const res = await request(app).get(
        '/api/v1/availability?practitionerId=507f1f77bcf86cd799439011&date=09-11-2026'
      );

      expect(res.status).toBe(400);
      expect(res.body.errors.some((e) => e.field === 'date')).toBe(true);
    });

    it('GET /api/v1/availability must reject request without practitionerId with 400', async () => {
      const res = await request(app).get('/api/v1/availability?date=2026-11-09');

      expect(res.status).toBe(400);
      expect(res.body.errors.some((e) => e.field === 'practitionerId')).toBe(true);
    });
  });

  describe('3. Availability Conflict and Office Collision Detection', () => {
    it('POST /api/v1/practitioners/:id/availability must respond 404 if practitioner does not exist', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .post('/api/v1/practitioners/507f1f77bcf86cd799439011/availability')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          dayOfWeek: 1,
          startTime: '08:00',
          endTime: '12:00',
          office: 'Office 101'
        });

      expect(res.status).toBe(404);
      expect(res.body.message).toContain('practitioner not found');
    });

    it('POST /api/v1/practitioners/:id/availability must respond 400 if practitioner is inactive', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .post(`/api/v1/practitioners/${inactiveDoctorId}/availability`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          dayOfWeek: 1,
          startTime: '08:00',
          endTime: '12:00',
          office: 'Office 101'
        });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain('inactive practitioner');
    });

    it('POST /api/v1/practitioners/:id/availability must allow configuring valid schedule for Doctor A (201)', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .post(`/api/v1/practitioners/${doctorAId}/availability`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          dayOfWeek: 1, // Monday
          startTime: '08:00',
          endTime: '12:00',
          slotDurationMinutes: 30,
          office: 'Office 101'
        });

      expect(res.status).toBe(201);
      expect(res.body.status).toBe('success');
      expect(res.body.data).toHaveProperty('_id');
      expect(res.body.data.practitionerId).toBe(doctorAId);
      expect(res.body.data.startTime).toBe('08:00');
      expect(res.body.data.endTime).toBe('12:00');
      expect(res.body.data.office).toBe('Office 101');
    });

    it('POST /api/v1/practitioners/:id/availability must respond 409 Conflict if Doctor A tries to overlap schedule same day', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .post(`/api/v1/practitioners/${doctorAId}/availability`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          dayOfWeek: 1,
          startTime: '10:00',
          endTime: '14:00',
          office: 'Office 102'
        });

      expect(res.status).toBe(409);
      expect(res.body.status).toBe('fail');
      expect(res.body.message).toContain('overlap');
    });

    it('POST /api/v1/practitioners/:id/availability must respond 409 Conflict if Doctor B tries to use same office during overlapping slot', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .post(`/api/v1/practitioners/${doctorBId}/availability`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          dayOfWeek: 1,
          startTime: '09:00',
          endTime: '11:00',
          office: 'Office 101'
        });

      expect(res.status).toBe(409);
      expect(res.body.status).toBe('fail');
      expect(res.body.message).toContain('Office 101');
    });

    it('POST /api/v1/practitioners/:id/availability must allow Doctor B to use same office without time overlap (201)', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .post(`/api/v1/practitioners/${doctorBId}/availability`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          dayOfWeek: 1,
          startTime: '13:00',
          endTime: '17:00',
          office: 'Office 101'
        });

      expect(res.status).toBe(201);
      expect(res.body.status).toBe('success');
    });

    it('POST /api/v1/practitioners/:id/availability must allow configuring multiple slots in an array (201)', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .post(`/api/v1/practitioners/${doctorAId}/availability`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send([
          {
            dayOfWeek: 2, // Tuesday
            startTime: '09:00',
            endTime: '13:00',
            office: 'Office 102'
          },
          {
            dayOfWeek: 4, // Thursday
            startTime: '14:00',
            endTime: '18:00',
            office: 'Office 103'
          }
        ]);

      expect(res.status).toBe(201);
      expect(res.body.status).toBe('success');
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data.length).toBe(2);
    });
  });

  describe('4. Slot Generation Algorithm and Booked Appointment Exclusion', () => {
    const testDate = '2026-11-09'; // Monday

    it('GET /api/v1/availability must calculate all available slots from base schedule', async () => {
      if (!isDBConnected) return;

      const res = await request(app).get(
        `/api/v1/availability?practitionerId=${doctorAId}&date=${testDate}`
      );

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
      expect(Array.isArray(res.body.data)).toBe(true);

      // Schedule from 08:00 to 12:00 in 30-min intervals generates 8 slots
      expect(res.body.data.length).toBe(8);
      expect(res.body.data[0]).toMatchObject({
        practitionerId: doctorAId,
        date: testDate,
        startTime: '08:00',
        endTime: '08:30',
        office: 'Office 101',
        available: true
      });
      expect(res.body.data[7]).toMatchObject({
        startTime: '11:30',
        endTime: '12:00',
        available: true
      });
    });

    it('GET /api/v1/availability must exclude occupied slots when an appointment is booked', async () => {
      if (!isDBConnected) return;

      // Book 08:30 - 09:00 slot
      await Appointment.create({
        patientId: testPatientId,
        practitionerId: doctorAId,
        date: new Date('2026-11-09T00:00:00.000Z'),
        startTime: '08:30',
        endTime: '09:00',
        office: 'Office 101',
        specialty: 'Cardiology',
        status: APPOINTMENT_STATUS.BOOKED
      });

      const res = await request(app).get(
        `/api/v1/availability?practitionerId=${doctorAId}&date=${testDate}`
      );

      expect(res.status).toBe(200);
      expect(res.body.data.length).toBe(7);

      // Verify slot 08:30 is excluded
      const bookedSlot = res.body.data.find((s) => s.startTime === '08:30');
      expect(bookedSlot).toBeUndefined();

      // Neighbor slots must remain
      expect(res.body.data.some((s) => s.startTime === '08:00')).toBe(true);
      expect(res.body.data.some((s) => s.startTime === '09:00')).toBe(true);
    });

    it('GET /api/v1/availability must re-enable slot if appointment is cancelled', async () => {
      if (!isDBConnected) return;

      // Cancel appointment
      await Appointment.findOneAndUpdate(
        {
          practitionerId: doctorAId,
          date: new Date('2026-11-09T00:00:00.000Z'),
          startTime: '08:30'
        },
        { status: APPOINTMENT_STATUS.CANCELLED }
      );

      const res = await request(app).get(
        `/api/v1/availability?practitionerId=${doctorAId}&date=${testDate}`
      );

      expect(res.status).toBe(200);
      expect(res.body.data.length).toBe(8);

      const slotReenabled = res.body.data.find((s) => s.startTime === '08:30');
      expect(slotReenabled).toBeDefined();
    });

    it('GET /api/v1/availability must return empty array if practitioner has no schedule for that day', async () => {
      if (!isDBConnected) return;

      const sundayDate = '2026-11-08'; // Sunday
      const res = await request(app).get(
        `/api/v1/availability?practitionerId=${doctorAId}&date=${sundayDate}`
      );

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual([]);
    });

    it('GET /api/v1/availability with ?office filter must filter corresponding slots', async () => {
      if (!isDBConnected) return;

      const res = await request(app).get(
        `/api/v1/availability?practitionerId=${doctorAId}&date=${testDate}&office=Office 101`
      );

      expect(res.status).toBe(200);
      expect(res.body.data.length).toBeGreaterThan(0);
      expect(res.body.data.every((s) => s.office === 'Office 101')).toBe(true);
    });

    it('GET /api/v1/practitioners/:id/availability must allow availability query via nested endpoint', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .get(`/api/v1/practitioners/${doctorAId}/availability?date=${testDate}`)
        .set('Authorization', `Bearer ${patientToken}`);

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
      expect(Array.isArray(res.body.data)).toBe(true);
    });
  });
});
