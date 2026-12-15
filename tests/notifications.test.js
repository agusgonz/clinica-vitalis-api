import { jest } from '@jest/globals';
import mongoose from 'mongoose';
import request from 'supertest';

const mockSendEachForMulticast = jest.fn();
const mockGetMessaging = jest.fn(() => ({
  sendEachForMulticast: mockSendEachForMulticast
}));
const mockInitializeApp = jest.fn(() => ({ name: '[DEFAULT]' }));
const mockCert = jest.fn((creds) => ({ mockCert: creds }));
const mockGetApps = jest.fn(() => []);

await jest.unstable_mockModule('firebase-admin/app', () => ({
  initializeApp: mockInitializeApp,
  cert: mockCert,
  getApps: mockGetApps
}));

await jest.unstable_mockModule('firebase-admin/messaging', () => ({
  getMessaging: mockGetMessaging
}));

const { default: app } = await import('../src/app.js');
const { config, validateEnv, parseFirebaseServiceAccountKey } =
  await import('../src/config/env.js');
const { connectDB, disconnectDB } = await import('../src/config/db.js');
const { getFirebaseMessaging, logFirebaseError, setFirebaseMessagingForTest } =
  await import('../src/config/firebase.js');
const { User } = await import('../src/modules/auth/user.model.js');
const { RefreshToken } = await import('../src/modules/auth/refreshToken.model.js');
const { Patient } = await import('../src/modules/patients/patient.model.js');
const { Practitioner } = await import('../src/modules/practitioners/practitioner.model.js');
const { Schedule } = await import('../src/modules/schedules/schedule.model.js');
const { Appointment } = await import('../src/modules/appointments/appointment.model.js');
const { Encounter } = await import('../src/modules/clinical/encounter.model.js');
const { MedicalProblem } = await import('../src/modules/clinical/medicalProblem.model.js');
const notificationService = await import('../src/modules/notifications/notification.service.js');
const { signAccessToken } = await import('../src/utils/jwt.js');
const { ROLES } = await import('../src/constants/roles.js');
const { APPOINTMENT_STATUS } = await import('../src/constants/appointmentStatus.js');
const { PROBLEM_CATEGORIES } = await import('../src/constants/problemCategories.js');
const { REDACTED_VALUE } = await import('../src/middlewares/logger.middleware.js');

describe('Test Suite: Firebase Cloud Messaging Push Notifications', () => {
  let isDBConnected = false;
  const originalFirebaseKey = config.firebase.serviceAccountKey;
  const TEST_EMAIL_DOMAIN = '@vitalis-fcm-test.com';
  const TEST_EMAIL_REGEX = /@vitalis-fcm-test\.com$/;
  const TEST_DNIS = ['91000001', '91000002'];
  const TEST_LICENSE = 'MN-FCM-1301';

  const sampleServiceAccount = {
    type: 'service_account',
    project_id: 'vitalis-test-project',
    private_key_id: 'key-123',
    private_key: '-----BEGIN PRIVATE KEY-----\\nMOCKKEY\\n-----END PRIVATE KEY-----\\n',
    client_email: 'firebase-adminsdk@vitalis-test-project.iam.gserviceaccount.com'
  };

  let patientUser;
  let otherUser;
  let doctorUser;
  let patientDoc;
  let doctorDoc;
  let patientToken;
  let otherUserToken;
  let doctorToken;
  let adminToken;

  const fallbackUnitPatientId = new mongoose.Types.ObjectId().toString();
  const fallbackUnitUserId = new mongoose.Types.ObjectId().toString();
  const fallbackUnitToken = signAccessToken({
    sub: fallbackUnitUserId,
    email: `unit${TEST_EMAIL_DOMAIN}`,
    role: ROLES.PATIENT,
    profileId: fallbackUnitPatientId
  });
  const fallbackUnitAdminToken = signAccessToken({
    sub: new mongoose.Types.ObjectId().toString(),
    email: `unit-admin${TEST_EMAIL_DOMAIN}`,
    role: ROLES.ADMIN
  });

  const cleanupFixtures = async () => {
    if (!isDBConnected) return;
    const [patients, practitioners] = await Promise.all([
      Patient.find({ dni: { $in: TEST_DNIS } }).select('_id'),
      Practitioner.find({ licenseNumber: TEST_LICENSE }).select('_id')
    ]);
    const patientIds = patients.map((d) => d._id);
    const practitionerIds = practitioners.map((d) => d._id);

    await Promise.all([
      Encounter.deleteMany({ patientId: { $in: patientIds } }),
      MedicalProblem.deleteMany({ patientId: { $in: patientIds } }),
      Appointment.deleteMany({ patientId: { $in: patientIds } }),
      Schedule.deleteMany({ practitionerId: { $in: practitionerIds } })
    ]);
    await Promise.all([
      Patient.deleteMany({ _id: { $in: patientIds } }),
      Practitioner.deleteMany({ _id: { $in: practitionerIds } }),
      User.deleteMany({ email: TEST_EMAIL_REGEX })
    ]);
  };

  beforeAll(async () => {
    const conn = await connectDB();
    if (conn) {
      isDBConnected = true;
      await cleanupFixtures();
      await Appointment.syncIndexes();

      patientUser = await User.create({
        email: `patient${TEST_EMAIL_DOMAIN}`,
        password: 'Password123!',
        role: ROLES.PATIENT,
        profileModel: 'Patient'
      });
      patientDoc = await Patient.create({
        dni: TEST_DNIS[0],
        firstName: 'Lucia',
        lastName: 'Push',
        birthDate: new Date('1991-06-15'),
        gender: 'F',
        userId: patientUser._id
      });
      patientUser.profileId = patientDoc._id;
      await patientUser.save();

      otherUser = await User.create({
        email: `other${TEST_EMAIL_DOMAIN}`,
        password: 'Password123!',
        role: ROLES.PATIENT,
        profileModel: 'Patient'
      });

      doctorUser = await User.create({
        email: `doctor${TEST_EMAIL_DOMAIN}`,
        password: 'Password123!',
        role: ROLES.PRACTITIONER,
        profileModel: 'Practitioner'
      });
      doctorDoc = await Practitioner.create({
        userId: doctorUser._id,
        licenseNumber: TEST_LICENSE,
        firstName: 'Marta',
        lastName: 'Clinica',
        specialties: ['Cardiology']
      });
      doctorUser.profileId = doctorDoc._id;
      await doctorUser.save();

      patientToken = signAccessToken({
        sub: patientUser._id.toString(),
        email: patientUser.email,
        role: ROLES.PATIENT,
        profileId: patientDoc._id.toString()
      });
      otherUserToken = signAccessToken({
        sub: otherUser._id.toString(),
        email: otherUser.email,
        role: ROLES.PATIENT
      });
      doctorToken = signAccessToken({
        sub: doctorUser._id.toString(),
        email: doctorUser.email,
        role: ROLES.PRACTITIONER,
        profileId: doctorDoc._id.toString()
      });
      adminToken = signAccessToken({
        sub: new mongoose.Types.ObjectId().toString(),
        email: `admin${TEST_EMAIL_DOMAIN}`,
        role: ROLES.ADMIN
      });
    }
  });

  afterAll(async () => {
    setFirebaseMessagingForTest(null);
    config.firebase.serviceAccountKey = originalFirebaseKey;
    await cleanupFixtures();
    if (isDBConnected) {
      await disconnectDB();
    }
  });

  beforeEach(() => {
    jest.clearAllMocks();
    setFirebaseMessagingForTest(null);
    config.firebase.serviceAccountKey = null;
    notificationService.clearClinicalNotificationCacheForTest();
  });

  afterEach(async () => {
    await notificationService.flushPendingNotificationsForTest();
  });

  describe('1. Environment & Firebase Admin SDK Initialization', () => {
    it('parseFirebaseServiceAccountKey must allow empty values, normalize newlines, and reject malformed input', () => {
      expect(parseFirebaseServiceAccountKey(undefined)).toBeNull();
      expect(parseFirebaseServiceAccountKey(null)).toBeNull();
      expect(parseFirebaseServiceAccountKey('')).toBeNull();
      expect(parseFirebaseServiceAccountKey('   ')).toBeNull();

      const parsed = parseFirebaseServiceAccountKey(JSON.stringify(sampleServiceAccount));
      expect(parsed.project_id).toBe('vitalis-test-project');
      expect(parsed.private_key).toContain('BEGIN PRIVATE KEY-----\nMOCKKEY\n');

      const parsedFromObj = parseFirebaseServiceAccountKey({
        project_id: 'obj-proj',
        client_email: 'fb@obj-proj.iam.gserviceaccount.com',
        private_key: 'line1\\nline2'
      });
      expect(parsedFromObj.private_key).toBe('line1\nline2');

      const envResult = validateEnv({
        FIREBASE_SERVICE_ACCOUNT_KEY: JSON.stringify(sampleServiceAccount)
      });
      expect(envResult.success).toBe(true);

      expect(validateEnv({ FIREBASE_SERVICE_ACCOUNT_KEY: 'invalid-json' }).success).toBe(false);
      expect(validateEnv({ FIREBASE_SERVICE_ACCOUNT_KEY: 12345 }).success).toBe(false);
      expect(validateEnv({ FIREBASE_SERVICE_ACCOUNT_KEY: ['not-an-object'] }).success).toBe(false);
      expect(
        validateEnv({ FIREBASE_SERVICE_ACCOUNT_KEY: JSON.stringify({ project_id: 'only-id' }) })
          .success
      ).toBe(false);
    });

    it('getFirebaseMessaging must return null silently when unconfigured and initialize once when configured', () => {
      expect(getFirebaseMessaging()).toBeNull();

      config.firebase.serviceAccountKey = {
        ...sampleServiceAccount,
        private_key: '-----BEGIN PRIVATE KEY-----\nMOCKKEY\n-----END PRIVATE KEY-----\n'
      };

      mockGetApps.mockReturnValueOnce([]);
      const client = getFirebaseMessaging();
      expect(client).toBeDefined();
      expect(mockCert).toHaveBeenCalledTimes(1);
      expect(mockInitializeApp).toHaveBeenCalledTimes(1);

      mockGetApps.mockReturnValueOnce([{ name: '[DEFAULT]' }]);
      getFirebaseMessaging();
      expect(mockInitializeApp).toHaveBeenCalledTimes(1);

      const overrideClient = { sendEachForMulticast: jest.fn() };
      setFirebaseMessagingForTest(overrideClient);
      expect(getFirebaseMessaging()).toBe(overrideClient);
    });

    it('getFirebaseMessaging and logFirebaseError must catch initialization errors and redact sensitive data', () => {
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      try {
        config.firebase.serviceAccountKey = sampleServiceAccount;
        mockGetApps.mockReturnValueOnce([]);
        mockInitializeApp.mockImplementationOnce(() => {
          throw new Error('token=secret_123 init failure');
        });

        expect(getFirebaseMessaging()).toBeNull();
        logFirebaseError('FCM dispatch', new Error('password=mySecretPassword'));
        logFirebaseError('FCM string error', 'token=plain_secret');
        logFirebaseError('FCM empty error', '');

        const errOutput = errorSpy.mock.calls.map((args) => args.join(' ')).join('\n');
        expect(errOutput).toContain(REDACTED_VALUE);
        expect(errOutput).toContain('Unknown error');
        expect(errOutput).not.toContain('secret_123');
        expect(errOutput).not.toContain('mySecretPassword');
        expect(errOutput).not.toContain('plain_secret');
      } finally {
        errorSpy.mockRestore();
      }
    });
  });

  describe('2. Unit Tests: Token Management, Push Dispatch, Templates & Endpoints', () => {
    it('POST and DELETE /api/v1/notifications/fcm-token must require authentication (401)', async () => {
      const postRes = await request(app)
        .post('/api/v1/notifications/fcm-token')
        .send({ token: 'fcm_token_example_12345', device: 'android' });
      expect(postRes.statusCode).toBe(401);

      const delRes = await request(app)
        .delete('/api/v1/notifications/fcm-token')
        .send({ token: 'fcm_token_example_12345' });
      expect(delRes.statusCode).toBe(401);
    });

    it('POST and DELETE must validate Zod schemas and redact token in 4xx request logs', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const shortToken = 'short';
        const resInvalid = await request(app)
          .post('/api/v1/notifications/fcm-token')
          .set('Authorization', `Bearer ${fallbackUnitToken}`)
          .send({ token: shortToken, device: 'symbian' });

        expect(resInvalid.statusCode).toBe(400);

        const resEmptyDel = await request(app)
          .delete('/api/v1/notifications/fcm-token')
          .set('Authorization', `Bearer ${fallbackUnitToken}`)
          .send({ token: '   ' });

        expect(resEmptyDel.statusCode).toBe(400);

        const warnOutput = warnSpy.mock.calls.map((args) => args.join(' ')).join('\n');
        expect(warnOutput).toContain(REDACTED_VALUE);
        expect(warnOutput).not.toContain(shortToken);
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('HTTP endpoints and service methods must register, deduplicate, unregister, and return 404 when inactive/missing', async () => {
      const fakeUserDoc = {
        _id: fallbackUnitUserId,
        isActive: true,
        fcmTokens: [{ token: 'fcm_unit_token_123456', device: 'ios', updatedAt: new Date(0) }],
        save: jest.fn().mockResolvedValue(undefined)
      };

      const findByIdSpy = jest.spyOn(User, 'findById').mockResolvedValue(fakeUserDoc);
      const updateManySpy = jest.spyOn(User, 'updateMany').mockResolvedValue({ modifiedCount: 1 });
      const findByIdAndUpdateSpy = jest.spyOn(User, 'findByIdAndUpdate').mockResolvedValue({
        _id: fallbackUnitUserId,
        fcmTokens: []
      });

      try {
        const regRes = await request(app)
          .post('/api/v1/notifications/fcm-token')
          .set('Authorization', `Bearer ${fallbackUnitToken}`)
          .send({ token: 'fcm_unit_token_123456', device: 'android' });

        expect(regRes.statusCode).toBe(200);
        expect(regRes.body.data).toEqual({
          registered: true,
          device: 'android',
          activeDevicesCount: 1
        });
        expect(updateManySpy).toHaveBeenCalledWith(
          { _id: { $ne: fallbackUnitUserId }, 'fcmTokens.token': 'fcm_unit_token_123456' },
          { $pull: { fcmTokens: { token: 'fcm_unit_token_123456' } } }
        );
        expect(fakeUserDoc.save).toHaveBeenCalledTimes(1);

        const delRes = await request(app)
          .delete('/api/v1/notifications/fcm-token')
          .set('Authorization', `Bearer ${fallbackUnitToken}`)
          .send({ token: 'fcm_unit_token_123456' });

        expect(delRes.statusCode).toBe(200);
        expect(delRes.body.data).toEqual({ unregistered: true, activeDevicesCount: 0 });

        findByIdSpy.mockResolvedValueOnce({ _id: fallbackUnitUserId, isActive: false });
        const inactiveRes = await request(app)
          .post('/api/v1/notifications/fcm-token')
          .set('Authorization', `Bearer ${fallbackUnitToken}`)
          .send({ token: 'fcm_unit_token_123456' });
        expect(inactiveRes.statusCode).toBe(404);

        findByIdAndUpdateSpy.mockResolvedValueOnce(null);
        const missingDelRes = await request(app)
          .delete('/api/v1/notifications/fcm-token')
          .set('Authorization', `Bearer ${fallbackUnitToken}`)
          .send({ token: 'fcm_unit_token_123456' });
        expect(missingDelRes.statusCode).toBe(404);
      } finally {
        findByIdSpy.mockRestore();
        updateManySpy.mockRestore();
        findByIdAndUpdateSpy.mockRestore();
      }
    });

    it('sendPushToUser and sendPushToPatient must handle no-ops, multicast, dead-token pull, Patient.userId fallback, and rejections', async () => {
      // Unconfigured Firebase -> silent no-op
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const unconfiguredRes = await notificationService.sendPushToUser(
          { _id: fallbackUnitUserId, fcmTokens: [{ token: 't1' }] },
          { title: 'T', body: 'B' }
        );
        expect(unconfiguredRes).toMatchObject({ sent: false, reason: 'firebase_not_configured' });
        expect(warnSpy).not.toHaveBeenCalled();
      } finally {
        warnSpy.mockRestore();
      }

      setFirebaseMessagingForTest({ sendEachForMulticast: mockSendEachForMulticast });

      expect(
        await notificationService.sendPushToUser(null, { title: 'T', body: 'B' })
      ).toMatchObject({
        sent: false,
        reason: 'user_not_found'
      });
      expect(
        await notificationService.sendPushToUser(
          { _id: fallbackUnitUserId, fcmTokens: [] },
          { title: 'T', body: 'B' }
        )
      ).toMatchObject({ sent: false, reason: 'no_tokens' });

      // Multicast with duplicate token + invalid token cleanup + data stringification
      const updateOneSpy = jest.spyOn(User, 'updateOne').mockResolvedValue({ modifiedCount: 1 });
      const userFindOneSpy = jest.spyOn(User, 'findOne');
      const patientFindByIdSpy = jest.spyOn(Patient, 'findById');
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

      try {
        mockSendEachForMulticast.mockResolvedValueOnce({
          successCount: 1,
          failureCount: 1,
          responses: [
            { success: true, messageId: 'm1' },
            { success: false, error: { code: 'messaging/invalid-registration-token' } }
          ]
        });

        const dispatchRes = await notificationService.sendPushToUser(
          {
            _id: fallbackUnitUserId,
            fcmTokens: [{ token: 'tok-live' }, { token: 'tok-live' }, { token: 'tok-bad' }]
          },
          {
            title: 'Test',
            body: 'Body',
            data: { num: 99, skippedNull: null, skippedUndef: undefined }
          }
        );

        expect(dispatchRes).toEqual({
          sent: true,
          successCount: 1,
          failureCount: 1,
          removedTokensCount: 1
        });
        expect(mockSendEachForMulticast).toHaveBeenCalledWith(
          expect.objectContaining({
            tokens: ['tok-live', 'tok-bad'],
            data: { num: '99' }
          })
        );
        expect(updateOneSpy).toHaveBeenCalledWith(
          { _id: fallbackUnitUserId },
          { $pull: { fcmTokens: { token: { $in: ['tok-bad'] } } } }
        );

        // Rejecting FCM client -> dispatch_error without throwing
        mockSendEachForMulticast.mockRejectedValueOnce(new Error('token=leak_attempt timeout'));
        const errDispatch = await notificationService.sendPushToUser(
          { _id: fallbackUnitUserId, fcmTokens: [{ token: 'tok-live' }] },
          { title: 'Test', body: 'Body' }
        );
        expect(errDispatch).toMatchObject({
          sent: false,
          reason: 'dispatch_error',
          failureCount: 1
        });

        // Primary lookup fails -> fallback through Patient.userId + populated patientId._id
        userFindOneSpy
          .mockReturnValueOnce({ select: jest.fn().mockResolvedValue(null) })
          .mockReturnValueOnce({
            select: jest
              .fn()
              .mockResolvedValue({ _id: fallbackUnitUserId, fcmTokens: [{ token: 'tok-fb' }] })
          });
        patientFindByIdSpy.mockReturnValueOnce({
          select: jest
            .fn()
            .mockResolvedValue({ _id: fallbackUnitPatientId, userId: fallbackUnitUserId })
        });
        mockSendEachForMulticast.mockResolvedValueOnce({
          successCount: 1,
          failureCount: 0,
          responses: [{ success: true }]
        });

        const fbRes = await notificationService.sendPushToPatient(
          { _id: fallbackUnitPatientId },
          { title: 'Fallback', body: 'Ok', data: {} }
        );
        expect(fbRes).toMatchObject({ sent: true, successCount: 1 });

        // DB failure while resolving patient -> resolution_error without throwing
        userFindOneSpy.mockReturnValueOnce({
          select: jest.fn().mockRejectedValue(new Error('DB read error'))
        });
        const resolutionErrRes = await notificationService.sendPushToPatient(
          fallbackUnitPatientId,
          {
            title: 'Err',
            body: 'Body'
          }
        );
        expect(resolutionErrRes).toMatchObject({ sent: false, reason: 'resolution_error' });

        // Missing patientId returns user_not_found cleanly
        expect(
          await notificationService.sendPushToPatient(null, { title: 'T', body: 'B' })
        ).toMatchObject({
          sent: false,
          reason: 'user_not_found'
        });
      } finally {
        updateOneSpy.mockRestore();
        userFindOneSpy.mockRestore();
        patientFindByIdSpy.mockRestore();
        errorSpy.mockRestore();
      }
    });

    it('domain dispatchers must emit Spanish user-facing texts and comply with Law 25.326 privacy rules', async () => {
      setFirebaseMessagingForTest({ sendEachForMulticast: mockSendEachForMulticast });
      mockSendEachForMulticast.mockResolvedValue({
        successCount: 1,
        failureCount: 0,
        responses: [{ success: true }]
      });

      const userFindOneSpy = jest.spyOn(User, 'findOne').mockImplementation(() => ({
        select: jest
          .fn()
          .mockResolvedValue({ _id: fallbackUnitUserId, fcmTokens: [{ token: 'tok-domain' }] })
      }));

      try {
        // Guard clauses when patientId is missing
        expect(await notificationService.notifyAppointmentBooked({})).toBeNull();
        expect(await notificationService.notifyAppointmentCancelled({})).toBeNull();
        expect(await notificationService.notifyAppointmentUpdated({})).toBeNull();
        expect(await notificationService.notifyEncounterCreated({})).toBeNull();

        await notificationService.notifyAppointmentBooked({
          _id: 'a1',
          patientId: fallbackUnitPatientId,
          date: 'invalid-date',
          startTime: '09:00'
        });
        await notificationService.notifyAppointmentCancelled({
          _id: 'a2',
          patientId: fallbackUnitPatientId,
          date: new Date('2027-05-10T00:00:00.000Z'),
          startTime: '10:30'
        });
        await notificationService.notifyAppointmentUpdated({
          _id: 'a3',
          patientId: fallbackUnitPatientId,
          status: APPOINTMENT_STATUS.BOOKED
        });
        await notificationService.notifyAppointmentUpdated({
          _id: 'a4',
          patientId: fallbackUnitPatientId,
          date: new Date('2027-05-11T00:00:00.000Z'),
          startTime: '11:00',
          status: APPOINTMENT_STATUS.CANCELLED
        });
        await notificationService.notifyEncounterCreated({
          _id: 'e1',
          patientId: fallbackUnitPatientId,
          reasonForVisit: 'SENSITIVE_ENCOUNTER_REASON'
        });
        await notificationService.notifyVitalsRecorded({
          _id: 'e2',
          patientId: fallbackUnitPatientId,
          vitals: { systolicBP: 165, temperature: 39.2 }
        });
        await notificationService.notifySoapRecorded({
          _id: 'e3',
          patientId: fallbackUnitPatientId,
          soap: { assessment: 'SENSITIVE_ASSESSMENT', plan: 'SECRET_RX_PLAN' }
        });
        await notificationService.notifyMedicalProblemRecorded({
          _id: 'p1',
          patientId: fallbackUnitPatientId,
          title: 'SENSITIVE_DIAGNOSIS_TITLE'
        });

        expect(mockSendEachForMulticast).toHaveBeenCalledTimes(8);
        const payloads = mockSendEachForMulticast.mock.calls.map(([arg]) => arg);

        expect(payloads[0].notification).toEqual({
          title: 'Turno confirmado',
          body: 'Tu cita médica ha sido confirmada.'
        });
        expect(payloads[1].notification).toEqual({
          title: 'Turno cancelado',
          body: 'Tu cita médica (2027-05-10 - 10:30 hs) ha sido cancelada.'
        });
        expect(payloads[2].notification.title).toBe('Turno reprogramado');
        expect(payloads[3].notification.title).toBe('Turno cancelado');
        expect(payloads[4].notification.title).toBe('Historial clínico actualizado');
        expect(payloads[5].notification.title).toBe('Historial clínico actualizado');
        expect(payloads[6].notification.title).toBe('Historial clínico actualizado');
        expect(payloads[7].notification.title).toBe('Historial clínico actualizado');

        const serialized = JSON.stringify(payloads);
        expect(serialized).not.toContain('SENSITIVE_ENCOUNTER_REASON');
        expect(serialized).not.toContain('165');
        expect(serialized).not.toContain('39.2');
        expect(serialized).not.toContain('SENSITIVE_ASSESSMENT');
        expect(serialized).not.toContain('SECRET_RX_PLAN');
        expect(serialized).not.toContain('SENSITIVE_DIAGNOSIS_TITLE');
      } finally {
        userFindOneSpy.mockRestore();
      }
    });

    it('notifyAppointmentCancelled must include specialty, DD/MM/YYYY date, startTime, practitioner name, and typed data when cancelled by practitioner/admin', async () => {
      setFirebaseMessagingForTest({ sendEachForMulticast: mockSendEachForMulticast });
      mockSendEachForMulticast.mockResolvedValue({
        successCount: 1,
        failureCount: 0,
        responses: [{ success: true }]
      });

      const practitionerId = new mongoose.Types.ObjectId().toString();
      const userFindOneSpy = jest.spyOn(User, 'findOne').mockImplementation(() => ({
        select: jest
          .fn()
          .mockResolvedValue({ _id: fallbackUnitUserId, fcmTokens: [{ token: 'tok-cancel' }] })
      }));
      const practitionerFindByIdSpy = jest
        .spyOn(Practitioner, 'findById')
        .mockImplementation(() => ({
          select: jest.fn().mockResolvedValue({
            _id: practitionerId,
            firstName: 'Alberto',
            lastName: 'Taquini'
          })
        }));

      try {
        await notificationService.notifyAppointmentCancelled(
          {
            _id: 'appt-cancel-1',
            patientId: fallbackUnitPatientId,
            practitionerId,
            specialty: 'Cardiology',
            date: new Date('2026-11-09T00:00:00.000Z'),
            startTime: '09:30'
          },
          { cancelledByRole: ROLES.PRACTITIONER }
        );

        expect(mockSendEachForMulticast).toHaveBeenCalledTimes(1);
        const callPayload = mockSendEachForMulticast.mock.calls[0][0];
        expect(callPayload.notification).toEqual({
          title: 'Turno cancelado',
          body: 'Tu turno de Cardiology del 09/11/2026 a las 09:30 con Alberto Taquini fue cancelado por el profesional.'
        });
        expect(callPayload.data).toEqual({
          type: 'appointment_cancelled',
          event: 'APPOINTMENT_CANCELLED',
          appointmentId: 'appt-cancel-1',
          date: '2026-11-09',
          startTime: '09:30',
          practitionerId
        });

        await notificationService.notifyAppointmentCancelled(
          {
            _id: 'appt-cancel-2',
            patientId: fallbackUnitPatientId,
            practitionerId: { _id: practitionerId, firstName: 'René', lastName: 'Favaloro' },
            specialty: 'Cardiology',
            date: new Date('2026-11-10T00:00:00.000Z'),
            startTime: '10:00'
          },
          { cancelledByRole: ROLES.ADMIN }
        );

        const adminPayload = mockSendEachForMulticast.mock.calls[1][0];
        expect(adminPayload.notification).toEqual({
          title: 'Turno cancelado',
          body: 'Tu turno de Cardiology del 10/11/2026 a las 10:00 con René Favaloro fue cancelado.'
        });
      } finally {
        userFindOneSpy.mockRestore();
        practitionerFindByIdSpy.mockRestore();
      }
    });

    it('dispatchNotificationAsync must run non-blockingly, capture sync/async errors via logFirebaseError, and flush cleanly', async () => {
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      try {
        expect(notificationService.dispatchNotificationAsync(null)).toBeNull();

        let executed = false;
        notificationService.dispatchNotificationAsync(async () => {
          await new Promise((resolve) => setTimeout(resolve, 10));
          executed = true;
        }, 'Async ok test');

        // Must NOT have completed synchronously right after scheduling
        expect(executed).toBe(false);

        // Synchronous throw and async rejection must both be captured without unhandledRejection
        notificationService.dispatchNotificationAsync(() => {
          throw new Error('token=sync_secret_boom');
        }, 'Sync throw context');

        notificationService.dispatchNotificationAsync(
          async () => Promise.reject(new Error('password=async_secret_boom')),
          'Async reject context'
        );

        await notificationService.flushPendingNotificationsForTest();
        expect(executed).toBe(true);

        const errLogs = errorSpy.mock.calls.map((args) => args.join(' ')).join('\n');
        expect(errLogs).toContain('Sync throw context');
        expect(errLogs).toContain('Async reject context');
        expect(errLogs).not.toContain('sync_secret_boom');
        expect(errLogs).not.toContain('async_secret_boom');
      } finally {
        errorSpy.mockRestore();
      }
    });

    it('clinical notification coalescing must suppress redundant alerts for the same patientId + encounterId within window', async () => {
      setFirebaseMessagingForTest({ sendEachForMulticast: mockSendEachForMulticast });
      mockSendEachForMulticast.mockResolvedValue({
        successCount: 1,
        failureCount: 0,
        responses: [{ success: true }]
      });

      const userFindOneSpy = jest.spyOn(User, 'findOne').mockImplementation(() => ({
        select: jest
          .fn()
          .mockResolvedValue({ _id: fallbackUnitUserId, fcmTokens: [{ token: 'tok-coal' }] })
      }));

      try {
        const sharedEncounterId = new mongoose.Types.ObjectId();

        // 1st milestone: SOAP recorded for encounter -> dispatches
        const soapRes = await notificationService.notifySoapRecorded({
          _id: sharedEncounterId,
          patientId: fallbackUnitPatientId
        });
        expect(soapRes).toMatchObject({ sent: true, successCount: 1 });

        // 2nd milestone: medical problem linked to the same encounter -> coalesced
        const linkedProblemRes = await notificationService.notifyMedicalProblemRecorded({
          _id: new mongoose.Types.ObjectId(),
          patientId: fallbackUnitPatientId,
          encounterId: sharedEncounterId
        });
        expect(linkedProblemRes).toMatchObject({ sent: false, reason: 'coalesced' });

        // 3rd milestone: standalone medical problem without encounterId -> dispatches
        const standaloneProblemRes = await notificationService.notifyMedicalProblemRecorded({
          _id: new mongoose.Types.ObjectId(),
          patientId: fallbackUnitPatientId
        });
        expect(standaloneProblemRes).toMatchObject({ sent: true, successCount: 1 });

        expect(mockSendEachForMulticast).toHaveBeenCalledTimes(2);
      } finally {
        userFindOneSpy.mockRestore();
      }
    });

    it('appointment controllers must skip self-notifications for patients, notify on third-party actions, and respond before FCM resolves', async () => {
      let resolveDeferredFcm;
      const deferredFcmMock = jest.fn(
        () =>
          new Promise((resolve) => {
            resolveDeferredFcm = resolve;
          })
      );
      setFirebaseMessagingForTest({ sendEachForMulticast: deferredFcmMock });

      const doctorProfileId = new mongoose.Types.ObjectId().toString();
      const apptId = new mongoose.Types.ObjectId().toString();

      const patientFindByIdSpy = jest.spyOn(Patient, 'findById').mockResolvedValue({
        _id: fallbackUnitPatientId
      });
      const practitionerFindByIdSpy = jest
        .spyOn(Practitioner, 'findById')
        .mockImplementation(() => ({
          select: jest.fn().mockResolvedValue({
            _id: doctorProfileId,
            firstName: 'Marta',
            lastName: 'Clinica',
            isActive: true
          }),
          then: (onFulfilled) =>
            Promise.resolve({
              _id: doctorProfileId,
              firstName: 'Marta',
              lastName: 'Clinica',
              specialties: ['Cardiology'],
              isActive: true
            }).then(onFulfilled)
        }));
      const scheduleFindOneSpy = jest
        .spyOn(Schedule, 'findOne')
        .mockResolvedValue({ office: 'Office 1' });
      const apptSaveSpy = jest.spyOn(Appointment.prototype, 'save').mockResolvedValue(undefined);
      const apptFindByIdSpy = jest.spyOn(Appointment, 'findById').mockImplementation(() => ({
        _id: apptId,
        patientId: fallbackUnitPatientId,
        practitionerId: doctorProfileId,
        specialty: 'Cardiology',
        date: new Date('2027-06-15T00:00:00.000Z'),
        startTime: '10:00',
        endTime: '10:30',
        status: APPOINTMENT_STATUS.BOOKED,
        save: jest.fn().mockResolvedValue(undefined)
      }));
      const apptFindOneSpy = jest.spyOn(Appointment, 'findOne').mockResolvedValue(null);
      const userFindOneSpy = jest.spyOn(User, 'findOne').mockImplementation(() => ({
        select: jest.fn().mockResolvedValue({
          _id: fallbackUnitUserId,
          fcmTokens: [{ token: 'tok-http-nonblock' }]
        })
      }));

      try {
        // 1. Patient self-booking -> 201, ZERO push notifications
        const selfBookRes = await request(app)
          .post('/api/v1/appointments')
          .set('Authorization', `Bearer ${fallbackUnitToken}`)
          .send({
            practitionerId: doctorProfileId,
            date: '2027-06-15',
            startTime: '09:00',
            endTime: '09:30'
          });
        expect(selfBookRes.statusCode).toBe(201);
        await notificationService.flushPendingNotificationsForTest();
        expect(deferredFcmMock).not.toHaveBeenCalled();

        // 2. Patient self-cancellation -> 200, ZERO push notifications
        const selfCancelRes = await request(app)
          .patch(`/api/v1/appointments/${apptId}/cancel`)
          .set('Authorization', `Bearer ${fallbackUnitToken}`);
        expect(selfCancelRes.statusCode).toBe(200);
        await notificationService.flushPendingNotificationsForTest();
        expect(deferredFcmMock).not.toHaveBeenCalled();

        // 3. Admin booking on behalf of patient -> 201 BEFORE FCM settles (non-blocking proof!)
        const adminBookRes = await request(app)
          .post('/api/v1/appointments')
          .set('Authorization', `Bearer ${fallbackUnitAdminToken}`)
          .send({
            patientId: fallbackUnitPatientId,
            practitionerId: doctorProfileId,
            date: '2027-06-15',
            startTime: '11:00',
            endTime: '11:30'
          });
        expect(adminBookRes.statusCode).toBe(201);
        // Response already returned while deferred FCM promise is still pending!
        await new Promise((resolve) => setImmediate(resolve));
        expect(deferredFcmMock).toHaveBeenCalledTimes(1);
        resolveDeferredFcm({ successCount: 1, failureCount: 0, responses: [{ success: true }] });
        await notificationService.flushPendingNotificationsForTest();

        // 4. Admin cancellation via PATCH /appointments/:id/cancel -> notifies with admin context
        deferredFcmMock.mockResolvedValue({
          successCount: 1,
          failureCount: 0,
          responses: [{ success: true }]
        });
        const adminCancelRes = await request(app)
          .patch(`/api/v1/appointments/${apptId}/cancel`)
          .set('Authorization', `Bearer ${fallbackUnitAdminToken}`);
        expect(adminCancelRes.statusCode).toBe(200);
        await notificationService.flushPendingNotificationsForTest();
        expect(deferredFcmMock).toHaveBeenCalledTimes(2);
        expect(deferredFcmMock.mock.calls[1][0].data.event).toBe('APPOINTMENT_CANCELLED');

        // 5. Practitioner cancellation via PATCH /appointments/:id/cancel -> notifies with practitioner context
        const fallbackUnitPractitionerToken = signAccessToken({
          sub: new mongoose.Types.ObjectId().toString(),
          email: `unit-pract${TEST_EMAIL_DOMAIN}`,
          role: ROLES.PRACTITIONER,
          profileId: doctorProfileId
        });
        const practCancelRes = await request(app)
          .patch(`/api/v1/appointments/${apptId}/cancel`)
          .set('Authorization', `Bearer ${fallbackUnitPractitionerToken}`);
        expect(practCancelRes.statusCode).toBe(200);
        await notificationService.flushPendingNotificationsForTest();
        expect(deferredFcmMock).toHaveBeenCalledTimes(3);
        expect(deferredFcmMock.mock.calls[2][0].notification.body).toContain('por el profesional.');

        // 6. Admin cancellation via PATCH /appointments/:id { status: 'cancelled' } -> propagates updatedByRole
        const adminPatchCancelRes = await request(app)
          .patch(`/api/v1/appointments/${apptId}`)
          .set('Authorization', `Bearer ${fallbackUnitAdminToken}`)
          .send({ status: APPOINTMENT_STATUS.CANCELLED });
        expect(adminPatchCancelRes.statusCode).toBe(200);
        await notificationService.flushPendingNotificationsForTest();
        expect(deferredFcmMock).toHaveBeenCalledTimes(4);
        expect(deferredFcmMock.mock.calls[3][0].notification.body).toContain('fue cancelado.');
      } finally {
        patientFindByIdSpy.mockRestore();
        practitionerFindByIdSpy.mockRestore();
        scheduleFindOneSpy.mockRestore();
        apptSaveSpy.mockRestore();
        apptFindByIdSpy.mockRestore();
        apptFindOneSpy.mockRestore();
        userFindOneSpy.mockRestore();
      }
    });

    it('clinical controllers must skip create/vitals noise, coalesce SOAP + linked diagnosis, and dispatch non-blockingly', async () => {
      let resolveSoapFcm;
      const deferredClinicalFcm = jest.fn(
        () =>
          new Promise((resolve) => {
            resolveSoapFcm = resolve;
          })
      );
      setFirebaseMessagingForTest({ sendEachForMulticast: deferredClinicalFcm });

      const encId = new mongoose.Types.ObjectId().toString();
      const practId = new mongoose.Types.ObjectId().toString();
      const patId = fallbackUnitPatientId;

      const practFindByIdSpy = jest.spyOn(Practitioner, 'findById').mockResolvedValue({
        _id: practId,
        isActive: true
      });
      const patFindByIdSpy = jest.spyOn(Patient, 'findById').mockResolvedValue({
        _id: patId
      });
      const encCreateSpy = jest.spyOn(Encounter, 'create').mockResolvedValue({
        _id: encId,
        patientId: patId,
        practitionerId: practId,
        reasonForVisit: 'SENSITIVE_REASON'
      });
      const encFindByIdSpy = jest.spyOn(Encounter, 'findById').mockImplementation(() => ({
        _id: encId,
        patientId: patId,
        practitionerId: practId,
        save: jest.fn().mockResolvedValue(undefined)
      }));
      const probCreateSpy = jest
        .spyOn(MedicalProblem, 'create')
        .mockImplementation(async (doc) => ({
          _id: new mongoose.Types.ObjectId().toString(),
          ...doc
        }));
      const userFindOneSpy = jest.spyOn(User, 'findOne').mockImplementation(() => ({
        select: jest.fn().mockResolvedValue({
          _id: fallbackUnitUserId,
          fcmTokens: [{ token: 'tok-clinical-http' }]
        })
      }));
      const practDoctorToken = signAccessToken({
        sub: new mongoose.Types.ObjectId().toString(),
        email: `dr-unit${TEST_EMAIL_DOMAIN}`,
        role: ROLES.PRACTITIONER,
        profileId: practId
      });

      try {
        // 1. Encounter creation -> 201, ZERO push notifications
        const encRes = await request(app)
          .post('/api/v1/encounters')
          .set('Authorization', `Bearer ${practDoctorToken}`)
          .send({ patientId: patId, reasonForVisit: 'Control clínico' });
        expect(encRes.statusCode).toBe(201);
        await notificationService.flushPendingNotificationsForTest();
        expect(deferredClinicalFcm).not.toHaveBeenCalled();

        // 2. Vitals -> 200, ZERO push notifications
        const vitalsRes = await request(app)
          .post(`/api/v1/encounters/${encId}/vitals`)
          .set('Authorization', `Bearer ${practDoctorToken}`)
          .send({ systolicBP: 120, diastolicBP: 80, weight: 70, temperature: 36.5 });
        expect(vitalsRes.statusCode).toBe(200);
        await notificationService.flushPendingNotificationsForTest();
        expect(deferredClinicalFcm).not.toHaveBeenCalled();

        // 3. SOAP -> 200 BEFORE FCM settles (non-blocking), sends 1 push
        const soapRes = await request(app)
          .post(`/api/v1/encounters/${encId}/soap`)
          .set('Authorization', `Bearer ${practDoctorToken}`)
          .send({
            subjective: 'Subjetivo clínico',
            objective: 'Objetivo clínico',
            assessment: 'Evaluación clínica',
            plan: 'Plan terapéutico'
          });
        expect(soapRes.statusCode).toBe(200);
        await new Promise((resolve) => setImmediate(resolve));
        expect(deferredClinicalFcm).toHaveBeenCalledTimes(1);
        expect(deferredClinicalFcm.mock.calls[0][0].data.event).toBe('CLINICAL_SOAP_RECORDED');
        resolveSoapFcm({ successCount: 1, failureCount: 0, responses: [{ success: true }] });
        await notificationService.flushPendingNotificationsForTest();

        // 4. Linked medical problem for same encounterId -> 201, coalesced (0 extra pushes!)
        const linkedProbRes = await request(app)
          .post(`/api/v1/patients/${patId}/medical-problems`)
          .set('Authorization', `Bearer ${practDoctorToken}`)
          .send({
            encounterId: encId,
            title: 'CONFIDENTIAL_DIAGNOSIS',
            category: PROBLEM_CATEGORIES.CHRONIC
          });
        expect(linkedProbRes.statusCode).toBe(201);
        await notificationService.flushPendingNotificationsForTest();
        expect(deferredClinicalFcm).toHaveBeenCalledTimes(1);

        // 5. Standalone medical problem without encounterId -> 201 even if FCM rejects
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        try {
          deferredClinicalFcm.mockRejectedValueOnce(new Error('FCM background outage'));
          const standaloneRes = await request(app)
            .post(`/api/v1/patients/${patId}/medical-problems`)
            .set('Authorization', `Bearer ${practDoctorToken}`)
            .send({
              title: 'CONFIDENTIAL_STANDALONE_DIAGNOSIS',
              category: PROBLEM_CATEGORIES.ACUTE
            });
          expect(standaloneRes.statusCode).toBe(201);
          await notificationService.flushPendingNotificationsForTest();
          expect(deferredClinicalFcm).toHaveBeenCalledTimes(2);
        } finally {
          errorSpy.mockRestore();
        }
      } finally {
        practFindByIdSpy.mockRestore();
        patFindByIdSpy.mockRestore();
        encCreateSpy.mockRestore();
        encFindByIdSpy.mockRestore();
        probCreateSpy.mockRestore();
        userFindOneSpy.mockRestore();
      }
    });

    it('POST /api/v1/auth/logout must optionally detach fcmToken while remaining backward-compatible', async () => {
      const rtFindUpdateSpy = jest.spyOn(RefreshToken, 'findOneAndUpdate').mockResolvedValue({
        userId: fallbackUnitUserId,
        token: 'rt_logout_123',
        revoked: true
      });
      const userUpdateOneSpy = jest
        .spyOn(User, 'updateOne')
        .mockResolvedValue({ modifiedCount: 1 });

      try {
        // Backward-compatible logout without fcmToken
        const plainLogout = await request(app)
          .post('/api/v1/auth/logout')
          .send({ refreshToken: 'rt_logout_123' });
        expect(plainLogout.statusCode).toBe(200);
        expect(userUpdateOneSpy).not.toHaveBeenCalled();

        // Logout with refreshToken + fcmToken detaches token from resolved user
        const fcmLogout = await request(app)
          .post('/api/v1/auth/logout')
          .send({ refreshToken: 'rt_logout_123', fcmToken: 'fcm_logout_tok_987' });
        expect(fcmLogout.statusCode).toBe(200);
        expect(userUpdateOneSpy).toHaveBeenCalledWith(
          { _id: fallbackUnitUserId },
          { $pull: { fcmTokens: { token: 'fcm_logout_tok_987' } } }
        );

        // Logout with Authorization Bearer + fcmToken (without refreshToken)
        const bearerLogout = await request(app)
          .post('/api/v1/auth/logout')
          .set('Authorization', `Bearer ${fallbackUnitToken}`)
          .send({ fcmToken: 'fcm_bearer_tok_456' });
        expect(bearerLogout.statusCode).toBe(200);
        expect(userUpdateOneSpy).toHaveBeenCalledWith(
          { _id: fallbackUnitUserId },
          { $pull: { fcmTokens: { token: 'fcm_bearer_tok_456' } } }
        );
      } finally {
        rtFindUpdateSpy.mockRestore();
        userUpdateOneSpy.mockRestore();
      }
    });
  });

  describe('3. Integration Tests with MongoDB: Tokens, Dead Cleanup & Controller Triggers', () => {
    it('must register, deduplicate, transfer across users on shared device, and unregister tokens in DB', async () => {
      if (!isDBConnected) return;
      const sharedToken = 'fcm_shared_device_token_987654321';

      // Register for otherUser first
      const firstReg = await request(app)
        .post('/api/v1/notifications/fcm-token')
        .set('Authorization', `Bearer ${otherUserToken}`)
        .send({ token: sharedToken, device: 'ios' });
      expect(firstReg.statusCode).toBe(200);
      expect(firstReg.body.data).toMatchObject({
        registered: true,
        device: 'ios',
        activeDevicesCount: 1
      });

      // Same token registered by patientUser must detach from otherUser
      const secondReg = await request(app)
        .post('/api/v1/notifications/fcm-token')
        .set('Authorization', `Bearer ${patientToken}`)
        .send({ token: sharedToken, device: 'android' });
      expect(secondReg.statusCode).toBe(200);
      expect(secondReg.body.data).toMatchObject({
        registered: true,
        device: 'android',
        activeDevicesCount: 1
      });

      // Refreshing same token must not create duplicates
      const refreshReg = await request(app)
        .post('/api/v1/notifications/fcm-token')
        .set('Authorization', `Bearer ${patientToken}`)
        .send({ token: sharedToken, device: 'android' });
      expect(refreshReg.statusCode).toBe(200);
      expect(refreshReg.body.data.activeDevicesCount).toBe(1);

      const reloadedOther = await User.findById(otherUser._id);
      expect(reloadedOther.fcmTokens).toHaveLength(0);

      // User JSON serialization must never leak fcmTokens
      const reloadedPatient = await User.findById(patientUser._id);
      expect(reloadedPatient.toJSON().fcmTokens).toBeUndefined();

      // Unregister token
      const delRes = await request(app)
        .delete('/api/v1/notifications/fcm-token')
        .set('Authorization', `Bearer ${patientToken}`)
        .send({ token: sharedToken });
      expect(delRes.statusCode).toBe(200);
      expect(delRes.body.data).toMatchObject({ unregistered: true, activeDevicesCount: 0 });
    });

    it('registerFcmToken and unregisterFcmToken must respond 404 for unknown or inactive users in DB', async () => {
      if (!isDBConnected) return;
      const unknownId = new mongoose.Types.ObjectId().toString();
      await expect(
        notificationService.registerFcmToken(unknownId, { token: 'fcm_unknown_user_token_123' })
      ).rejects.toMatchObject({ statusCode: 404 });

      await expect(
        notificationService.unregisterFcmToken(unknownId, 'fcm_unknown_user_token_123')
      ).rejects.toMatchObject({ statusCode: 404 });
    });

    it('must auto-remove invalid/unregistered tokens in DB and tolerate FCM SDK rejections', async () => {
      if (!isDBConnected) return;
      const validToken = 'fcm_valid_token_00001';
      const deadToken = 'fcm_expired_token_00002';

      await User.updateOne(
        { _id: patientUser._id },
        {
          $set: {
            fcmTokens: [
              { token: validToken, device: 'android', updatedAt: new Date() },
              { token: deadToken, device: 'ios', updatedAt: new Date() }
            ]
          }
        }
      );

      config.firebase.serviceAccountKey = sampleServiceAccount;
      mockGetApps.mockReturnValue([{ name: '[DEFAULT]' }]);
      mockSendEachForMulticast.mockResolvedValueOnce({
        successCount: 1,
        failureCount: 1,
        responses: [
          { success: true, messageId: 'msg-1' },
          { success: false, error: { code: 'messaging/registration-token-not-registered' } }
        ]
      });

      const result = await notificationService.sendPushToPatient(patientDoc._id, {
        title: 'Test Title',
        body: 'Test Body',
        data: { event: 'TEST_EVENT', resourceId: 12345 }
      });

      expect(result).toMatchObject({
        sent: true,
        successCount: 1,
        failureCount: 1,
        removedTokensCount: 1
      });
      expect(mockSendEachForMulticast).toHaveBeenCalledWith(
        expect.objectContaining({
          tokens: [validToken, deadToken],
          data: { event: 'TEST_EVENT', resourceId: '12345' }
        })
      );

      const updatedUser = await User.findById(patientUser._id);
      expect(updatedUser.fcmTokens.map((t) => t.token)).toEqual([validToken]);

      // Error resilience check
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      try {
        mockSendEachForMulticast.mockRejectedValueOnce(new Error('FCM network timeout'));
        const errResult = await notificationService.sendPushToPatient(patientDoc._id, {
          title: 'Test Title',
          body: 'Test Body'
        });
        expect(errResult).toMatchObject({ sent: false, reason: 'dispatch_error' });
      } finally {
        errorSpy.mockRestore();
      }
    });

    it('must gracefully no-op when user is missing or has zero device tokens in DB', async () => {
      if (!isDBConnected) return;
      config.firebase.serviceAccountKey = sampleServiceAccount;
      mockGetApps.mockReturnValue([{ name: '[DEFAULT]' }]);

      const noUserRes = await notificationService.sendPushToPatient(new mongoose.Types.ObjectId(), {
        title: 'T',
        body: 'B'
      });
      expect(noUserRes).toMatchObject({ sent: false, reason: 'user_not_found' });

      const noTokenRes = await notificationService.sendPushToUser(otherUser, {
        title: 'T',
        body: 'B'
      });
      expect(noTokenRes).toMatchObject({ sent: false, reason: 'no_tokens' });
    });

    it('must dispatch privacy-safe push alerts for appointment lifecycle and clinical events without failing on FCM errors', async () => {
      if (!isDBConnected) return;

      const deviceToken = 'fcm_patient_live_token_123456';
      await User.updateOne(
        { _id: patientUser._id },
        { $set: { fcmTokens: [{ token: deviceToken, device: 'android', updatedAt: new Date() }] } }
      );

      config.firebase.serviceAccountKey = sampleServiceAccount;
      mockGetApps.mockReturnValue([{ name: '[DEFAULT]' }]);
      mockSendEachForMulticast.mockResolvedValue({
        successCount: 1,
        failureCount: 0,
        responses: [{ success: true, messageId: 'msg-ok' }]
      });

      // 1. Patient self-booking -> 0 push notifications (no self-confirmation spam)
      const bookRes = await request(app)
        .post('/api/v1/appointments')
        .set('Authorization', `Bearer ${patientToken}`)
        .send({
          practitionerId: doctorDoc._id.toString(),
          date: '2027-05-10',
          startTime: '09:00',
          endTime: '09:30'
        });
      expect(bookRes.statusCode).toBe(201);
      const appointmentId = bookRes.body.data._id;

      // 2. Admin reschedules appointment -> 1 push notification (APPOINTMENT_UPDATED)
      const updateRes = await request(app)
        .patch(`/api/v1/appointments/${appointmentId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ startTime: '09:30', endTime: '10:00' });
      expect(updateRes.statusCode).toBe(200);

      // 3. Patient self-cancels appointment -> 0 push notifications
      const cancelRes = await request(app)
        .patch(`/api/v1/appointments/${appointmentId}/cancel`)
        .set('Authorization', `Bearer ${patientToken}`);
      expect(cancelRes.statusCode).toBe(200);

      // 4. Admin books appointment on behalf of patient -> 1 push notification (APPOINTMENT_BOOKED)
      const adminBookRes = await request(app)
        .post('/api/v1/appointments')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          patientId: patientDoc._id.toString(),
          practitionerId: doctorDoc._id.toString(),
          date: '2027-05-10',
          startTime: '10:30',
          endTime: '11:00'
        });
      expect(adminBookRes.statusCode).toBe(201);

      // 5. Practitioner cancels appointment -> 1 push notification (APPOINTMENT_CANCELLED)
      const practCancelRes = await request(app)
        .patch(`/api/v1/appointments/${adminBookRes.body.data._id}/cancel`)
        .set('Authorization', `Bearer ${doctorToken}`)
        .send({ cancellationReason: 'Practitioner schedule adjustment' });
      expect(practCancelRes.statusCode).toBe(200);

      // 6. Create clinical encounter -> 0 push notifications (consultation just started)
      const SECRET_REASON = 'CONFIDENTIAL_BIOPSY_FOLLOWUP';
      const encRes = await request(app)
        .post('/api/v1/encounters')
        .set('Authorization', `Bearer ${doctorToken}`)
        .send({
          patientId: patientDoc._id.toString(),
          reasonForVisit: SECRET_REASON
        });
      expect(encRes.statusCode).toBe(201);
      const encounterId = encRes.body.data._id;

      // 7. Record vitals -> 0 push notifications (intermediate step)
      const vitalsRes = await request(app)
        .post(`/api/v1/encounters/${encounterId}/vitals`)
        .set('Authorization', `Bearer ${doctorToken}`)
        .send({ systolicBP: 138, diastolicBP: 88, weight: 72.5, temperature: 37.8 });
      expect(vitalsRes.statusCode).toBe(200);

      // 8. Record SOAP note -> 1 consolidated push notification (CLINICAL_SOAP_RECORDED)
      const SECRET_SOAP_PLAN = 'PRESCRIBE_SECRET_MEDICATION_500MG';
      const soapRes = await request(app)
        .post(`/api/v1/encounters/${encounterId}/soap`)
        .set('Authorization', `Bearer ${doctorToken}`)
        .send({
          subjective: 'SENSITIVE_SUBJECTIVE_SYMPTOM',
          objective: 'SENSITIVE_OBJECTIVE_FINDING',
          assessment: 'SENSITIVE_DIAGNOSTIC_ASSESSMENT',
          plan: SECRET_SOAP_PLAN
        });
      expect(soapRes.statusCode).toBe(200);

      await notificationService.flushPendingNotificationsForTest();

      // 9. Record medical problem linked to same encounter -> coalesced (0 extra pushes)
      const SECRET_DIAGNOSIS = 'CONFIDENTIAL_CHRONIC_PATHOLOGY_XYZ';
      const linkedProblemRes = await request(app)
        .post(`/api/v1/patients/${patientDoc._id.toString()}/medical-problems`)
        .set('Authorization', `Bearer ${doctorToken}`)
        .send({
          encounterId,
          title: SECRET_DIAGNOSIS,
          category: PROBLEM_CATEGORIES.CHRONIC
        });
      expect(linkedProblemRes.statusCode).toBe(201);

      // 10. Standalone medical problem (no encounterId) - even if FCM rejects, HTTP must stay 201!
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      try {
        mockSendEachForMulticast.mockRejectedValueOnce(new Error('Simulated FCM outage'));
        const problemRes = await request(app)
          .post(`/api/v1/patients/${patientDoc._id.toString()}/medical-problems`)
          .set('Authorization', `Bearer ${doctorToken}`)
          .send({
            title: SECRET_DIAGNOSIS,
            category: PROBLEM_CATEGORIES.CHRONIC
          });
        expect(problemRes.statusCode).toBe(201);
        await notificationService.flushPendingNotificationsForTest();
      } finally {
        errorSpy.mockRestore();
      }

      // 5 notifications total: 3 third-party appointment alerts + 1 consolidated encounter SOAP + 1 standalone diagnosis
      expect(mockSendEachForMulticast).toHaveBeenCalledTimes(5);

      // Law 25.326 & 26.529 audit: zero sensitive clinical strings in ANY push payload
      const allSerializedPayloads = JSON.stringify(mockSendEachForMulticast.mock.calls);
      expect(allSerializedPayloads).not.toContain(SECRET_REASON);
      expect(allSerializedPayloads).not.toContain('138');
      expect(allSerializedPayloads).not.toContain('37.8');
      expect(allSerializedPayloads).not.toContain('SENSITIVE_SUBJECTIVE_SYMPTOM');
      expect(allSerializedPayloads).not.toContain(SECRET_SOAP_PLAN);
      expect(allSerializedPayloads).not.toContain(SECRET_DIAGNOSIS);
      expect(allSerializedPayloads).not.toContain(TEST_DNIS[0]);
    });
  });
});
