import { jest } from '@jest/globals';
import mongoose from 'mongoose';
import request from 'supertest';

const mockSendEachForMulticast = jest.fn();

const { default: app } = await import('../src/app.js');
const { connectDB, disconnectDB } = await import('../src/config/db.js');
const { setFirebaseMessagingForTest } = await import('../src/config/firebase.js');
const { flushPendingNotificationsForTest } =
  await import('../src/modules/notifications/notification.service.js');
const { User } = await import('../src/modules/auth/user.model.js');
const { Patient } = await import('../src/modules/patients/patient.model.js');
const { Practitioner } = await import('../src/modules/practitioners/practitioner.model.js');
const { Appointment } = await import('../src/modules/appointments/appointment.model.js');
const { signAccessToken } = await import('../src/utils/jwt.js');
const { ROLES } = await import('../src/constants/roles.js');
const { APPOINTMENT_STATUS } = await import('../src/constants/appointmentStatus.js');

describe('Test Suite: Practitioner Schedule, Practitioner Cancellation & FCM Push', () => {
  let isDBConnected = false;

  const practitioner1UserId = new mongoose.Types.ObjectId().toString();
  const practitioner1ProfileId = new mongoose.Types.ObjectId().toString();
  const practitioner2UserId = new mongoose.Types.ObjectId().toString();
  const practitioner2ProfileId = new mongoose.Types.ObjectId().toString();
  const patient1UserId = new mongoose.Types.ObjectId().toString();
  const patient1ProfileId = new mongoose.Types.ObjectId().toString();
  const adminUserId = new mongoose.Types.ObjectId().toString();

  const practitioner1Token = signAccessToken({
    sub: practitioner1UserId,
    email: 'dr1@vitalis-p14.com',
    role: ROLES.PRACTITIONER,
    profileId: practitioner1ProfileId
  });

  const practitionerNoProfileIdToken = signAccessToken({
    sub: practitioner1UserId,
    email: 'dr1@vitalis-p14.com',
    role: ROLES.PRACTITIONER
  });

  const practitioner2Token = signAccessToken({
    sub: practitioner2UserId,
    email: 'dr2@vitalis-p14.com',
    role: ROLES.PRACTITIONER,
    profileId: practitioner2ProfileId
  });

  const patientToken = signAccessToken({
    sub: patient1UserId,
    email: 'pat1@vitalis-p14.com',
    role: ROLES.PATIENT,
    profileId: patient1ProfileId
  });

  const adminToken = signAccessToken({
    sub: adminUserId,
    email: 'admin@vitalis-p14.com',
    role: ROLES.ADMIN
  });

  const buildChainableFind = (results) => {
    const chain = {
      populate: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      limit: jest.fn().mockResolvedValue(results)
    };
    return chain;
  };

  let dbPractitioner1, dbPractitioner2, dbPatient1, dbPatientUser1;

  const cleanupDbFixtures = async () => {
    if (!isDBConnected) return;
    await Appointment.deleteMany({
      practitionerId: {
        $in: [dbPractitioner1?._id, dbPractitioner2?._id].filter(Boolean)
      }
    });
    await Practitioner.deleteMany({ licenseNumber: { $in: ['MN-P14-001', 'MN-P14-002'] } });
    await Patient.deleteMany({ dni: { $in: ['88000001', '88000002'] } });
    await User.deleteMany({ email: /@vitalis-p14-db\.com$/ });
  };

  beforeAll(async () => {
    const conn = await connectDB();
    if (conn) {
      isDBConnected = true;
      await cleanupDbFixtures();
      await Appointment.syncIndexes();

      const dr1User = await User.create({
        email: 'dr1@vitalis-p14-db.com',
        password: 'Password123!',
        role: ROLES.PRACTITIONER,
        profileModel: 'Practitioner'
      });
      dbPractitioner1 = await Practitioner.create({
        userId: dr1User._id,
        licenseNumber: 'MN-P14-001',
        firstName: 'René',
        lastName: 'Favaloro',
        specialties: ['Cardiology']
      });
      dr1User.profileId = dbPractitioner1._id;
      await dr1User.save();

      const dr2User = await User.create({
        email: 'dr2@vitalis-p14-db.com',
        password: 'Password123!',
        role: ROLES.PRACTITIONER,
        profileModel: 'Practitioner'
      });
      dbPractitioner2 = await Practitioner.create({
        userId: dr2User._id,
        licenseNumber: 'MN-P14-002',
        firstName: 'Cecilia',
        lastName: 'Grierson',
        specialties: ['General Medicine']
      });
      dr2User.profileId = dbPractitioner2._id;
      await dr2User.save();

      dbPatientUser1 = await User.create({
        email: 'pat1@vitalis-p14-db.com',
        password: 'Password123!',
        role: ROLES.PATIENT,
        profileModel: 'Patient',
        fcmTokens: [{ token: 'fcm_live_p14_token_1', device: 'android' }]
      });
      dbPatient1 = await Patient.create({
        userId: dbPatientUser1._id,
        dni: '88000001',
        firstName: 'Juan',
        lastName: 'Pérez',
        birthDate: new Date('1990-01-15'),
        gender: 'M',
        phone: '2615551111'
      });
      dbPatientUser1.profileId = dbPatient1._id;
      await dbPatientUser1.save();
    }
  });

  afterAll(async () => {
    setFirebaseMessagingForTest(null);
    await cleanupDbFixtures();
    if (isDBConnected) {
      await disconnectDB();
    }
  });

  beforeEach(() => {
    jest.clearAllMocks();
    setFirebaseMessagingForTest(null);
  });

  afterEach(async () => {
    await flushPendingNotificationsForTest();
  });

  describe('1. GET /api/v1/practitioners/me/appointments (Unit & HTTP Validation)', () => {
    it('must reject unauthenticated requests (401) and non-practitioner roles patient/admin (403)', async () => {
      const unauth = await request(app).get('/api/v1/practitioners/me/appointments');
      expect(unauth.status).toBe(401);

      const asPatient = await request(app)
        .get('/api/v1/practitioners/me/appointments')
        .set('Authorization', `Bearer ${patientToken}`);
      expect(asPatient.status).toBe(403);

      const asAdmin = await request(app)
        .get('/api/v1/practitioners/me/appointments')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(asAdmin.status).toBe(403);
    });

    it('must reject invalid date formats and from > to range with 400 Bad Request', async () => {
      const badDate = await request(app)
        .get('/api/v1/practitioners/me/appointments?date=09-11-2026')
        .set('Authorization', `Bearer ${practitioner1Token}`);
      expect(badDate.status).toBe(400);

      const invertedRange = await request(app)
        .get('/api/v1/practitioners/me/appointments?from=2026-11-15&to=2026-11-10')
        .set('Authorization', `Bearer ${practitioner1Token}`);
      expect(invertedRange.status).toBe(400);
      expect(invertedRange.body.errors.some((e) => e.message.includes('From date'))).toBe(true);
    });

    it('must return 404 when no Practitioner profile exists for the authenticated user', async () => {
      const findByIdSpy = jest.spyOn(Practitioner, 'findById').mockResolvedValueOnce(null);
      const findOneSpy = jest.spyOn(Practitioner, 'findOne').mockResolvedValueOnce(null);

      try {
        const res = await request(app)
          .get('/api/v1/practitioners/me/appointments')
          .set('Authorization', `Bearer ${practitioner1Token}`);

        expect(res.status).toBe(404);
        expect(res.body.status).toBe('fail');
      } finally {
        findByIdSpy.mockRestore();
        findOneSpy.mockRestore();
      }
    });

    it('must resolve practitionerId from JWT (ignoring query practitionerId/patientId), apply date/from/to/status filters, sort chronologically, populate fields and return pagination meta', async () => {
      const practitionerDoc = {
        _id: new mongoose.Types.ObjectId(practitioner1ProfileId),
        userId: new mongoose.Types.ObjectId(practitioner1UserId),
        licenseNumber: 'MN-P14-UNIT',
        firstName: 'René',
        lastName: 'Favaloro',
        specialties: ['Cardiology']
      };

      const sampleAppointments = [
        {
          _id: new mongoose.Types.ObjectId().toString(),
          patientId: {
            _id: patient1ProfileId,
            dni: '88000001',
            firstName: 'Juan',
            lastName: 'Pérez',
            phone: '2615551111'
          },
          practitionerId: {
            _id: practitioner1ProfileId,
            licenseNumber: 'MN-P14-UNIT',
            firstName: 'René',
            lastName: 'Favaloro',
            specialties: ['Cardiology']
          },
          specialty: 'Cardiology',
          office: 'Office 1',
          date: '2026-11-09T00:00:00.000Z',
          startTime: '09:00',
          endTime: '09:30',
          status: APPOINTMENT_STATUS.BOOKED
        }
      ];

      const findByIdSpy = jest.spyOn(Practitioner, 'findById').mockResolvedValue(practitionerDoc);
      const findOneSpy = jest.spyOn(Practitioner, 'findOne').mockResolvedValue(practitionerDoc);
      const findChain = buildChainableFind(sampleAppointments);
      const apptFindSpy = jest.spyOn(Appointment, 'find').mockReturnValue(findChain);
      const apptCountSpy = jest.spyOn(Appointment, 'countDocuments').mockResolvedValue(1);

      try {
        // 1. Exact date filter + IDOR query params ignored
        const resDate = await request(app)
          .get(
            `/api/v1/practitioners/me/appointments?date=2026-11-09&status=booked&practitionerId=${practitioner2ProfileId}&patientId=${patient1ProfileId}&page=2&limit=25`
          )
          .set('Authorization', `Bearer ${practitioner1Token}`);

        expect(resDate.status).toBe(200);
        expect(resDate.body.status).toBe('success');
        expect(resDate.body.data).toHaveLength(1);
        expect(resDate.body.data[0].patientId.dni).toBe('88000001');
        expect(resDate.body.data[0].practitionerId.firstName).toBe('René');
        expect(resDate.body.meta).toEqual({
          page: 2,
          limit: 25,
          total: 1,
          totalPages: 1
        });

        const usedFilter = apptFindSpy.mock.calls[0][0];
        expect(usedFilter.practitionerId.toString()).toBe(practitioner1ProfileId);
        expect(usedFilter.patientId).toBeUndefined();
        expect(usedFilter.status).toBe('booked');
        expect(usedFilter.date.$gte.toISOString()).toBe('2026-11-09T00:00:00.000Z');
        expect(usedFilter.date.$lte.toISOString()).toBe('2026-11-09T23:59:59.999Z');
        expect(findChain.populate).toHaveBeenCalledWith(
          'patientId',
          'dni firstName lastName phone'
        );
        expect(findChain.populate).toHaveBeenCalledWith(
          'practitionerId',
          'licenseNumber firstName lastName specialties'
        );
        expect(findChain.sort).toHaveBeenCalledWith({ date: 1, startTime: 1 });
        expect(findChain.skip).toHaveBeenCalledWith(25);
        expect(findChain.limit).toHaveBeenCalledWith(25);

        // 2. Inclusive from/to range + fallback resolution by userId when JWT lacks profileId
        const resRange = await request(app)
          .get('/api/v1/practitioners/me/appointments?from=2026-11-09&to=2026-11-13')
          .set('Authorization', `Bearer ${practitionerNoProfileIdToken}`);

        expect(resRange.status).toBe(200);
        expect(findOneSpy).toHaveBeenCalledWith({ userId: practitioner1UserId });
        const rangeFilter = apptFindSpy.mock.calls[1][0];
        expect(rangeFilter.date.$gte.toISOString()).toBe('2026-11-09T00:00:00.000Z');
        expect(rangeFilter.date.$lte.toISOString()).toBe('2026-11-13T23:59:59.999Z');
      } finally {
        findByIdSpy.mockRestore();
        findOneSpy.mockRestore();
        apptFindSpy.mockRestore();
        apptCountSpy.mockRestore();
      }
    });
  });

  describe('2. PATCH /api/v1/appointments/:id/cancel by Practitioner & FCM Push (Unit & HTTP)', () => {
    it('must allow assigned practitioner to cancel (200), keep body optional, save cancellationReason if provided, and send FCM push', async () => {
      setFirebaseMessagingForTest({ sendEachForMulticast: mockSendEachForMulticast });
      mockSendEachForMulticast.mockResolvedValue({
        successCount: 1,
        failureCount: 0,
        responses: [{ success: true, messageId: 'msg-p14-1' }]
      });

      const apptId = new mongoose.Types.ObjectId().toString();
      const apptDoc = {
        _id: apptId,
        patientId: patient1ProfileId,
        practitionerId: practitioner1ProfileId,
        specialty: 'Cardiology',
        date: new Date('2026-11-09T00:00:00.000Z'),
        startTime: '09:30',
        endTime: '10:00',
        status: APPOINTMENT_STATUS.BOOKED,
        save: jest.fn().mockResolvedValue(undefined)
      };

      const apptFindByIdSpy = jest.spyOn(Appointment, 'findById').mockResolvedValue(apptDoc);
      const userFindOneSpy = jest.spyOn(User, 'findOne').mockImplementation(() => ({
        select: jest.fn().mockResolvedValue({
          _id: patient1UserId,
          fcmTokens: [{ token: 'fcm_tok_patient_1' }]
        })
      }));
      const practitionerFindByIdSpy = jest
        .spyOn(Practitioner, 'findById')
        .mockImplementation(() => ({
          select: jest.fn().mockResolvedValue({
            _id: practitioner1ProfileId,
            firstName: 'René',
            lastName: 'Favaloro'
          })
        }));
      const practitionerFindOneSpy = jest.spyOn(Practitioner, 'findOne').mockImplementation(() => ({
        select: jest.fn().mockResolvedValue({ _id: practitioner1ProfileId })
      }));

      try {
        // Without body
        const res = await request(app)
          .patch(`/api/v1/appointments/${apptId}/cancel`)
          .set('Authorization', `Bearer ${practitioner1Token}`);

        expect(res.status).toBe(200);
        expect(apptDoc.status).toBe(APPOINTMENT_STATUS.CANCELLED);
        expect(apptDoc.save).toHaveBeenCalledTimes(1);

        await flushPendingNotificationsForTest();
        expect(mockSendEachForMulticast).toHaveBeenCalledTimes(1);

        const pushArg = mockSendEachForMulticast.mock.calls[0][0];
        expect(pushArg.tokens).toEqual(['fcm_tok_patient_1']);
        expect(pushArg.notification).toEqual({
          title: 'Turno cancelado',
          body: 'Tu turno de Cardiology del 09/11/2026 a las 09:30 con René Favaloro fue cancelado por el profesional.'
        });
        expect(pushArg.data).toEqual({
          type: 'appointment_cancelled',
          event: 'APPOINTMENT_CANCELLED',
          appointmentId: apptId,
          date: '2026-11-09',
          startTime: '09:30',
          practitionerId: practitioner1ProfileId
        });

        // With optional cancellationReason and fallback resolution by userId (JWT without profileId)
        apptDoc.status = APPOINTMENT_STATUS.BOOKED;
        const resWithReason = await request(app)
          .patch(`/api/v1/appointments/${apptId}/cancel`)
          .set('Authorization', `Bearer ${practitionerNoProfileIdToken}`)
          .send({ cancellationReason: 'Emergency surgery' });

        expect(resWithReason.status).toBe(200);
        expect(practitionerFindOneSpy).toHaveBeenCalledWith({ userId: practitioner1UserId });
        expect(apptDoc.cancellationReason).toBe('Emergency surgery');
        await flushPendingNotificationsForTest();
      } finally {
        apptFindByIdSpy.mockRestore();
        userFindOneSpy.mockRestore();
        practitionerFindByIdSpy.mockRestore();
        practitionerFindOneSpy.mockRestore();
      }
    });

    it('must reject with 403 when a practitioner attempts to cancel another practitioner appointment', async () => {
      const apptId = new mongoose.Types.ObjectId().toString();
      const apptDoc = {
        _id: apptId,
        patientId: patient1ProfileId,
        practitionerId: practitioner1ProfileId,
        status: APPOINTMENT_STATUS.BOOKED
      };

      const apptFindByIdSpy = jest.spyOn(Appointment, 'findById').mockResolvedValue(apptDoc);

      try {
        const res = await request(app)
          .patch(`/api/v1/appointments/${apptId}/cancel`)
          .set('Authorization', `Bearer ${practitioner2Token}`);

        expect(res.status).toBe(403);
        expect(res.body.message).toContain('another practitioner');
        expect(mockSendEachForMulticast).not.toHaveBeenCalled();
      } finally {
        apptFindByIdSpy.mockRestore();
      }
    });

    it('must return 400 when appointment is already cancelled or attended, and 404 when missing', async () => {
      const apptId = new mongoose.Types.ObjectId().toString();
      const apptFindByIdSpy = jest.spyOn(Appointment, 'findById');

      try {
        apptFindByIdSpy.mockResolvedValueOnce(null);
        const notFoundRes = await request(app)
          .patch(`/api/v1/appointments/${apptId}/cancel`)
          .set('Authorization', `Bearer ${practitioner1Token}`);
        expect(notFoundRes.status).toBe(404);

        apptFindByIdSpy.mockResolvedValueOnce({
          _id: apptId,
          patientId: patient1ProfileId,
          practitionerId: practitioner1ProfileId,
          status: APPOINTMENT_STATUS.CANCELLED
        });
        const cancelledRes = await request(app)
          .patch(`/api/v1/appointments/${apptId}/cancel`)
          .set('Authorization', `Bearer ${practitioner1Token}`);
        expect(cancelledRes.status).toBe(400);

        apptFindByIdSpy.mockResolvedValueOnce({
          _id: apptId,
          patientId: patient1ProfileId,
          practitionerId: practitioner1ProfileId,
          status: APPOINTMENT_STATUS.ATTENDED
        });
        const attendedRes = await request(app)
          .patch(`/api/v1/appointments/${apptId}/cancel`)
          .set('Authorization', `Bearer ${practitioner1Token}`);
        expect(attendedRes.status).toBe(400);
      } finally {
        apptFindByIdSpy.mockRestore();
      }
    });

    it('must still return 200 OK when patient has no FCM tokens or when FCM dispatch fails', async () => {
      const apptId = new mongoose.Types.ObjectId().toString();
      const apptDoc = {
        _id: apptId,
        patientId: patient1ProfileId,
        practitionerId: practitioner1ProfileId,
        specialty: 'Cardiology',
        date: new Date('2026-11-09T00:00:00.000Z'),
        startTime: '09:30',
        status: APPOINTMENT_STATUS.BOOKED,
        save: jest.fn().mockResolvedValue(undefined)
      };

      const apptFindByIdSpy = jest.spyOn(Appointment, 'findById').mockResolvedValue(apptDoc);
      const userFindOneSpy = jest.spyOn(User, 'findOne').mockImplementation(() => ({
        select: jest.fn().mockResolvedValue({ _id: patient1UserId, fcmTokens: [] })
      }));
      const patientFindByIdSpy = jest.spyOn(Patient, 'findById').mockImplementation(() => ({
        select: jest.fn().mockResolvedValue(null)
      }));
      const practitionerFindByIdSpy = jest
        .spyOn(Practitioner, 'findById')
        .mockImplementation(() => ({
          select: jest.fn().mockResolvedValue({
            _id: practitioner1ProfileId,
            firstName: 'René',
            lastName: 'Favaloro'
          })
        }));
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

      try {
        setFirebaseMessagingForTest({ sendEachForMulticast: mockSendEachForMulticast });

        // Case 1: patient has no FCM tokens -> 200 OK silently
        const noTokensRes = await request(app)
          .patch(`/api/v1/appointments/${apptId}/cancel`)
          .set('Authorization', `Bearer ${practitioner1Token}`);
        expect(noTokensRes.status).toBe(200);
        await flushPendingNotificationsForTest();
        expect(mockSendEachForMulticast).not.toHaveBeenCalled();

        // Case 2: FCM rejects -> 200 OK without breaking cancellation
        apptDoc.status = APPOINTMENT_STATUS.BOOKED;
        userFindOneSpy.mockImplementation(() => ({
          select: jest.fn().mockResolvedValue({
            _id: patient1UserId,
            fcmTokens: [{ token: 'fcm_tok_fail' }]
          })
        }));
        mockSendEachForMulticast.mockRejectedValueOnce(new Error('FCM outage'));

        const fcmFailRes = await request(app)
          .patch(`/api/v1/appointments/${apptId}/cancel`)
          .set('Authorization', `Bearer ${practitioner1Token}`);
        expect(fcmFailRes.status).toBe(200);
        await flushPendingNotificationsForTest();
        expect(mockSendEachForMulticast).toHaveBeenCalledTimes(1);
      } finally {
        apptFindByIdSpy.mockRestore();
        userFindOneSpy.mockRestore();
        patientFindByIdSpy.mockRestore();
        practitionerFindByIdSpy.mockRestore();
        errorSpy.mockRestore();
      }
    });
  });

  describe('3. End-to-End Integration with MongoDB (when connected)', () => {
    it('GET /api/v1/practitioners/me/appointments must filter by date, range, status, pagination, and isolate from other practitioners', async () => {
      if (!isDBConnected) return;

      const dr1Token = signAccessToken({
        sub: dbPractitioner1.userId.toString(),
        email: 'dr1@vitalis-p14-db.com',
        role: ROLES.PRACTITIONER,
        profileId: dbPractitioner1._id.toString()
      });

      const apptDay1 = await Appointment.create({
        patientId: dbPatient1._id,
        practitionerId: dbPractitioner1._id,
        specialty: 'Cardiology',
        office: 'Office 1',
        date: new Date('2026-12-01T00:00:00.000Z'),
        startTime: '10:00',
        endTime: '10:30',
        status: APPOINTMENT_STATUS.BOOKED
      });

      await Appointment.create({
        patientId: dbPatient1._id,
        practitionerId: dbPractitioner1._id,
        specialty: 'Cardiology',
        office: 'Office 1',
        date: new Date('2026-12-01T00:00:00.000Z'),
        startTime: '08:00',
        endTime: '08:30',
        status: APPOINTMENT_STATUS.ATTENDED
      });

      await Appointment.create({
        patientId: dbPatient1._id,
        practitionerId: dbPractitioner1._id,
        specialty: 'Cardiology',
        office: 'Office 1',
        date: new Date('2026-12-03T00:00:00.000Z'),
        startTime: '11:00',
        endTime: '11:30',
        status: APPOINTMENT_STATUS.BOOKED
      });

      // Belongs to practitioner 2 (must NEVER be returned to practitioner 1)
      const foreignAppt = await Appointment.create({
        patientId: dbPatient1._id,
        practitionerId: dbPractitioner2._id,
        specialty: 'General Medicine',
        office: 'Office 2',
        date: new Date('2026-12-01T00:00:00.000Z'),
        startTime: '09:00',
        endTime: '09:30',
        status: APPOINTMENT_STATUS.BOOKED
      });

      // Date filter + IDOR param ignored
      const resByDate = await request(app)
        .get(
          `/api/v1/practitioners/me/appointments?date=2026-12-01&practitionerId=${dbPractitioner2._id.toString()}`
        )
        .set('Authorization', `Bearer ${dr1Token}`);
      expect(resByDate.status).toBe(200);
      expect(resByDate.body.data).toHaveLength(2);
      expect(resByDate.body.data.map((a) => a.startTime)).toEqual(['08:00', '10:00']);
      expect(
        resByDate.body.data.every((a) => a.practitionerId._id === dbPractitioner1._id.toString())
      ).toBe(true);
      expect(resByDate.body.data[0].patientId.dni).toBe('88000001');

      // Range + status + pagination
      const resRange = await request(app)
        .get(
          '/api/v1/practitioners/me/appointments?from=2026-12-01&to=2026-12-03&status=booked&page=1&limit=1'
        )
        .set('Authorization', `Bearer ${dr1Token}`);
      expect(resRange.status).toBe(200);
      expect(resRange.body.data).toHaveLength(1);
      expect(resRange.body.meta).toEqual({ page: 1, limit: 1, total: 2, totalPages: 2 });

      // Practitioner 1 cancels their own appointment and triggers FCM push; cannot cancel foreignAppt
      setFirebaseMessagingForTest({ sendEachForMulticast: mockSendEachForMulticast });
      mockSendEachForMulticast.mockResolvedValueOnce({
        successCount: 1,
        failureCount: 0,
        responses: [{ success: true }]
      });

      const forbiddenCancel = await request(app)
        .patch(`/api/v1/appointments/${foreignAppt._id}/cancel`)
        .set('Authorization', `Bearer ${dr1Token}`);
      expect(forbiddenCancel.status).toBe(403);

      const okCancel = await request(app)
        .patch(`/api/v1/appointments/${apptDay1._id}/cancel`)
        .set('Authorization', `Bearer ${dr1Token}`)
        .send({ cancellationReason: 'Practitioner conference' });
      expect(okCancel.status).toBe(200);
      expect(okCancel.body.data.status).toBe(APPOINTMENT_STATUS.CANCELLED);
      await flushPendingNotificationsForTest();
      expect(mockSendEachForMulticast).toHaveBeenCalledTimes(1);
    });
  });
});
