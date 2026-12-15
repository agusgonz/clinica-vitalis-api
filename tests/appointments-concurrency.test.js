import request from 'supertest';
import app from '../src/app.js';
import { connectDB, disconnectDB } from '../src/config/db.js';
import { Practitioner } from '../src/modules/practitioners/practitioner.model.js';
import { User } from '../src/modules/auth/user.model.js';
import { Patient } from '../src/modules/patients/patient.model.js';
import { Schedule } from '../src/modules/schedules/schedule.model.js';
import { Appointment } from '../src/modules/appointments/appointment.model.js';
import { signAccessToken } from '../src/utils/jwt.js';
import { ROLES } from '../src/constants/roles.js';
import { APPOINTMENT_STATUS } from '../src/constants/appointmentStatus.js';

describe('Test Suite: Concurrency and Medical Appointments Management', () => {
  let isDBConnected = false;

  let patient1User, patient1Doc, patient1Token;
  let patient2User, patient2Doc, patient2Token;
  let doctorUser, doctorDoc, doctorToken;

  let adminToken = signAccessToken({
    sub: 'admin_citas_id',
    email: 'admin@citas-test.com',
    role: ROLES.ADMIN
  });

  const testDate = '2026-11-09'; // Monday

  beforeAll(async () => {
    const conn = await connectDB();
    if (conn) {
      isDBConnected = true;

      // Clean up previous test data
      await User.deleteMany({ email: /.*@citas-test\.com/ });
      await Patient.deleteMany({ dni: { $in: ['11223344', '55667788'] } });
      await Practitioner.deleteMany({ licenseNumber: 'MN-CITAS-100' });
      await Schedule.deleteMany({});
      await Appointment.deleteMany({});
      await Appointment.syncIndexes();

      // 1. Create Patient 1
      patient1Doc = await Patient.create({
        dni: '11223344',
        firstName: 'Carlos',
        lastName: 'Gómez',
        birthDate: new Date('1988-04-12'),
        gender: 'M',
        phone: '2615550001'
      });
      patient1User = await User.create({
        email: 'paciente1@citas-test.com',
        password: 'PasswordSegura123!',
        role: ROLES.PATIENT,
        profileModel: 'Patient',
        profileId: patient1Doc._id
      });
      patient1Doc.userId = patient1User._id;
      await patient1Doc.save();
      patient1Token = signAccessToken({
        sub: patient1User._id.toString(),
        email: patient1User.email,
        role: ROLES.PATIENT,
        profileId: patient1Doc._id.toString()
      });

      // 2. Create Patient 2
      patient2Doc = await Patient.create({
        dni: '55667788',
        firstName: 'Mariana',
        lastName: 'López',
        birthDate: new Date('1992-09-25'),
        gender: 'F',
        phone: '2615550002'
      });
      patient2User = await User.create({
        email: 'paciente2@citas-test.com',
        password: 'PasswordSegura123!',
        role: ROLES.PATIENT,
        profileModel: 'Patient',
        profileId: patient2Doc._id
      });
      patient2Doc.userId = patient2User._id;
      await patient2Doc.save();
      patient2Token = signAccessToken({
        sub: patient2User._id.toString(),
        email: patient2User.email,
        role: ROLES.PATIENT,
        profileId: patient2Doc._id.toString()
      });

      // 3. Create Doctor
      doctorUser = await User.create({
        email: 'medico@citas-test.com',
        password: 'PasswordSegura123!',
        role: ROLES.PRACTITIONER
      });
      doctorDoc = await Practitioner.create({
        userId: doctorUser._id,
        licenseNumber: 'MN-CITAS-100',
        firstName: 'Alberto',
        lastName: 'Taquini',
        specialties: ['Cardiology'],
        isActive: true
      });
      doctorToken = signAccessToken({
        sub: doctorUser._id.toString(),
        email: doctorUser.email,
        role: ROLES.PRACTITIONER,
        profileId: doctorDoc._id.toString()
      });

      // 4. Create Admin Token
      adminToken = signAccessToken({
        sub: 'admin_citas_id',
        email: 'admin@citas-test.com',
        role: ROLES.ADMIN
      });

      // 5. Configure Base Schedule for Doctor (Mondays 08:00 to 12:00)
      await Schedule.create({
        practitionerId: doctorDoc._id,
        dayOfWeek: 1, // Monday
        startTime: '08:00',
        endTime: '12:00',
        slotDurationMinutes: 30,
        office: 'Office 101',
        isActive: true
      });
    }
  });

  afterAll(async () => {
    if (isDBConnected) {
      await User.deleteMany({ email: /.*@citas-test\.com/ });
      await Patient.deleteMany({ dni: { $in: ['11223344', '55667788'] } });
      await Practitioner.deleteMany({ licenseNumber: 'MN-CITAS-100' });
      await Schedule.deleteMany({});
      await Appointment.deleteMany({});
      await disconnectDB();
    }
  });

  describe('1. Access Control and RBAC Authorization', () => {
    it('POST /api/v1/appointments must reject unauthenticated requests with 401', async () => {
      const res = await request(app).post('/api/v1/appointments').send({
        practitionerId: '507f1f77bcf86cd799439011',
        date: testDate,
        startTime: '08:00',
        endTime: '08:30'
      });

      expect(res.status).toBe(401);
      expect(res.body.status).toBe('fail');
    });

    it('POST /api/v1/appointments must reject requests with practitioner role with 403 Forbidden', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .post('/api/v1/appointments')
        .set('Authorization', `Bearer ${doctorToken}`)
        .send({
          practitionerId: doctorDoc._id.toString(),
          date: testDate,
          startTime: '08:00',
          endTime: '08:30'
        });

      expect(res.status).toBe(403);
      expect(res.body.message).toContain('Forbidden access');
    });

    it('GET /api/v1/appointments/my must reject requests from admin with 403', async () => {
      const res = await request(app)
        .get('/api/v1/appointments/my')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(403);
    });

    it('GET /api/v1/appointments (global grid) must reject requests from patients with 403', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .get('/api/v1/appointments')
        .set('Authorization', `Bearer ${patient1Token}`);

      expect(res.status).toBe(403);
    });
  });

  describe('2. Declarative Validations with Zod', () => {
    it('POST /api/v1/appointments must reject empty payload with 400', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .post('/api/v1/appointments')
        .set('Authorization', `Bearer ${patient1Token}`)
        .send({});

      expect(res.status).toBe(400);
      expect(res.body.status).toBe('fail');
    });

    it('POST /api/v1/appointments must reject startTime >= endTime with 400', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .post('/api/v1/appointments')
        .set('Authorization', `Bearer ${patient1Token}`)
        .send({
          practitionerId: doctorDoc._id.toString(),
          date: testDate,
          startTime: '10:00',
          endTime: '09:30'
        });

      expect(res.status).toBe(400);
      expect(
        res.body.errors.some((e) => e.message.includes('Start time must be before end time'))
      ).toBe(true);
    });

    it('POST /api/v1/appointments must reject invalid date format with 400', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .post('/api/v1/appointments')
        .set('Authorization', `Bearer ${patient1Token}`)
        .send({
          practitionerId: doctorDoc._id.toString(),
          date: '09-11-2026',
          startTime: '08:00',
          endTime: '08:30'
        });

      expect(res.status).toBe(400);
      expect(res.body.errors.some((e) => e.field === 'date')).toBe(true);
    });
  });

  describe('3. IDOR Mitigation and Patient Isolation', () => {
    it('POST /api/v1/appointments as patient must ignore body patientId and use JWT token identity', async () => {
      if (!isDBConnected) return;

      // Patient 1 tries to book on behalf of Patient 2
      const res = await request(app)
        .post('/api/v1/appointments')
        .set('Authorization', `Bearer ${patient1Token}`)
        .send({
          patientId: patient2Doc._id.toString(), // IDOR attempt
          practitionerId: doctorDoc._id.toString(),
          date: testDate,
          startTime: '10:00',
          endTime: '10:30'
        });

      expect(res.status).toBe(201);
      // Assigned patient MUST be Patient 1 from token, not Patient 2
      expect(res.body.data.patientId).toBe(patient1Doc._id.toString());
    });

    it('GET /api/v1/appointments/my must only list appointments for the authenticated patient', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .get('/api/v1/appointments/my')
        .set('Authorization', `Bearer ${patient1Token}`);

      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data.length).toBeGreaterThanOrEqual(1);
      expect(res.body.data.every((c) => c.patientId === patient1Doc._id.toString())).toBe(true);
    });

    it('PATCH /api/v1/appointments/:id/cancel must reject if patient tries to cancel another patient appointment (403)', async () => {
      if (!isDBConnected) return;

      const apptP1 = await Appointment.findOne({ patientId: patient1Doc._id });

      // Patient 2 attempts to cancel Patient 1 appointment
      const res = await request(app)
        .patch(`/api/v1/appointments/${apptP1._id}/cancel`)
        .set('Authorization', `Bearer ${patient2Token}`);

      expect(res.status).toBe(403);
      expect(res.body.message).toContain(
        'cannot cancel an appointment belonging to another patient'
      );
    });
  });

  describe('4. Atomic Concurrency Control and Double-booking Prevention', () => {
    it('Two simultaneous requests for the same appointment slot must yield 1 Success (201) and 1 Conflict (409)', async () => {
      if (!isDBConnected) return;

      const sharedSlot = {
        practitionerId: doctorDoc._id.toString(),
        date: testDate,
        startTime: '08:00',
        endTime: '08:30',
        office: 'Office 101'
      };

      // Fire both requests concurrently using Promise.all
      const [booking1, booking2] = await Promise.all([
        request(app)
          .post('/api/v1/appointments')
          .set('Authorization', `Bearer ${patient1Token}`)
          .send(sharedSlot),
        request(app)
          .post('/api/v1/appointments')
          .set('Authorization', `Bearer ${patient2Token}`)
          .send(sharedSlot)
      ]);

      const statuses = [booking1.status, booking2.status];

      // Exactly one must win (201) and the other must be rejected by collision (409)
      expect(statuses).toContain(201);
      expect(statuses).toContain(409);

      const conflictResponse = booking1.status === 409 ? booking1 : booking2;
      expect(conflictResponse.body.status).toBe('fail');
      expect(conflictResponse.body.message).toContain('already booked by another patient');

      // Verify in database that only 1 active appointment was saved for that slot
      const apptsInDb = await Appointment.find({
        practitionerId: doctorDoc._id,
        date: new Date(Date.UTC(2026, 10, 9, 0, 0, 0, 0)),
        startTime: '08:00',
        status: APPOINTMENT_STATUS.BOOKED
      });

      expect(apptsInDb.length).toBe(1);
    });

    it('Cancelling the appointment must release the slot so another patient can book it immediately', async () => {
      if (!isDBConnected) return;

      const bookedAppt = await Appointment.findOne({
        practitionerId: doctorDoc._id,
        startTime: '08:00',
        status: APPOINTMENT_STATUS.BOOKED
      });

      const tokenOwner =
        bookedAppt.patientId.toString() === patient1Doc._id.toString()
          ? patient1Token
          : patient2Token;
      const tokenOther =
        bookedAppt.patientId.toString() === patient1Doc._id.toString()
          ? patient2Token
          : patient1Token;

      // Owner cancels appointment
      const cancelRes = await request(app)
        .patch(`/api/v1/appointments/${bookedAppt._id}/cancel`)
        .set('Authorization', `Bearer ${tokenOwner}`);

      expect(cancelRes.status).toBe(200);
      expect(cancelRes.body.data.status).toBe(APPOINTMENT_STATUS.CANCELLED);

      // Other patient books the released slot
      const newBookingRes = await request(app)
        .post('/api/v1/appointments')
        .set('Authorization', `Bearer ${tokenOther}`)
        .send({
          practitionerId: doctorDoc._id.toString(),
          date: testDate,
          startTime: '08:00',
          endTime: '08:30'
        });

      // Must succeed (201 Created) because the partial unique index ignores cancelled appointments
      expect(newBookingRes.status).toBe(201);
      expect(newBookingRes.body.data.status).toBe(APPOINTMENT_STATUS.BOOKED);
    });
  });

  describe('5. Administrative Appointment Management', () => {
    it('POST /api/v1/appointments allows admin to book appointments specifying patientId (201)', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .post('/api/v1/appointments')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          patientId: patient2Doc._id.toString(),
          practitionerId: doctorDoc._id.toString(),
          date: testDate,
          startTime: '11:00',
          endTime: '11:30',
          office: 'Office 101'
        });

      expect(res.status).toBe(201);
      expect(res.body.data.patientId).toBe(patient2Doc._id.toString());
    });

    it('GET /api/v1/appointments allows admin users to query global grid (200)', async () => {
      if (!isDBConnected) return;

      const res = await request(app)
        .get('/api/v1/appointments?page=1&limit=10')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.meta).toHaveProperty('total');
      expect(res.body.data.length).toBeGreaterThanOrEqual(2);
    });

    it('PATCH /api/v1/appointments/:id allows admin to reschedule appointment time (200)', async () => {
      if (!isDBConnected) return;

      const appt = await Appointment.findOne({
        status: APPOINTMENT_STATUS.BOOKED,
        startTime: '11:00'
      });

      const res = await request(app)
        .patch(`/api/v1/appointments/${appt._id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          startTime: '11:30',
          endTime: '12:00'
        });

      expect(res.status).toBe(200);
      expect(res.body.data.startTime).toBe('11:30');
      expect(res.body.data.endTime).toBe('12:00');
    });

    it('PATCH /api/v1/appointments/:id must respond 409 Conflict if rescheduled to an occupied slot', async () => {
      if (!isDBConnected) return;

      const apptToReschedule = await Appointment.findOne({
        startTime: '11:30',
        status: APPOINTMENT_STATUS.BOOKED
      });

      const res = await request(app)
        .patch(`/api/v1/appointments/${apptToReschedule._id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          startTime: '08:00',
          endTime: '08:30'
        });

      expect(res.status).toBe(409);
      expect(res.body.status).toBe('fail');
      expect(res.body.message).toContain('already occupied');
    });
  });
});
