import { connectDB, disconnectDB } from '../src/config/db.js';
import { User } from '../src/modules/auth/user.model.js';
import { RefreshToken } from '../src/modules/auth/refreshToken.model.js';
import { Patient } from '../src/modules/patients/patient.model.js';
import { Practitioner } from '../src/modules/practitioners/practitioner.model.js';
import { Schedule } from '../src/modules/schedules/schedule.model.js';
import { Appointment } from '../src/modules/appointments/appointment.model.js';
import { Encounter } from '../src/modules/clinical/encounter.model.js';
import { MedicalProblem } from '../src/modules/clinical/medicalProblem.model.js';
import { APPOINTMENT_STATUS } from '../src/constants/appointmentStatus.js';

describe('Test Suite: NoSQL Index Optimization and Strategy (MongoDB Best Practices)', () => {
  let isDBConnected = false;

  beforeAll(async () => {
    const conn = await connectDB();
    if (conn) {
      isDBConnected = true;
      // Force index synchronization in the MongoDB engine
      await Promise.all([
        User.syncIndexes(),
        RefreshToken.syncIndexes(),
        Patient.syncIndexes(),
        Practitioner.syncIndexes(),
        Schedule.syncIndexes(),
        Appointment.syncIndexes(),
        Encounter.syncIndexes(),
        MedicalProblem.syncIndexes()
      ]);
    }
  });

  afterAll(async () => {
    if (isDBConnected) {
      await disconnectDB();
    }
  });

  describe('1. User Collection', () => {
    it('must have a unique index on email and an index on profileId for reverse lookups', async () => {
      if (!isDBConnected) return;
      const indexes = await User.collection.indexes();

      const emailIndex = indexes.find((idx) => idx.key.email === 1);
      expect(emailIndex).toBeDefined();
      expect(emailIndex.unique).toBe(true);

      const profileIndex = indexes.find((idx) => idx.key.profileId === 1);
      expect(profileIndex).toBeDefined();

      const fcmTokenIndex = indexes.find((idx) => idx.key['fcmTokens.token'] === 1);
      expect(fcmTokenIndex).toBeDefined();
    });
  });

  describe('2. RefreshToken Collection', () => {
    it('must have a TTL index on expiresAt, unique token, and compound { userId: 1, revoked: 1 }', async () => {
      if (!isDBConnected) return;
      const indexes = await RefreshToken.collection.indexes();

      // Unique token
      const tokenIndex = indexes.find((idx) => idx.key.token === 1);
      expect(tokenIndex).toBeDefined();
      expect(tokenIndex.unique).toBe(true);

      // TTL Index
      const ttlIndex = indexes.find((idx) => idx.key.expiresAt === 1);
      expect(ttlIndex).toBeDefined();
      expect(ttlIndex.expireAfterSeconds).toBe(0);

      // Compound index { userId: 1, revoked: 1 }
      const userRevokedIndex = indexes.find((idx) => idx.key.userId === 1 && idx.key.revoked === 1);
      expect(userRevokedIndex).toBeDefined();
    });
  });

  describe('3. Patient Collection', () => {
    it('must have unique DNI, index on userId, and optimizations for alphabetical sort and pagination', async () => {
      if (!isDBConnected) return;
      const indexes = await Patient.collection.indexes();

      // Unique DNI
      const dniIndex = indexes.find((idx) => idx.key.dni === 1);
      expect(dniIndex).toBeDefined();
      expect(dniIndex.unique).toBe(true);

      // userId for profile linking
      const userIndex = indexes.find((idx) => idx.key.userId === 1);
      expect(userIndex).toBeDefined();

      // Compound index for sort by lastName and firstName
      const nameIndex = indexes.find((idx) => idx.key.lastName === 1 && idx.key.firstName === 1);
      expect(nameIndex).toBeDefined();

      // Index to prevent in-RAM sort when ordering by createdAt
      const createdIndex = indexes.find((idx) => idx.key.createdAt === -1);
      expect(createdIndex).toBeDefined();
    });
  });

  describe('4. Practitioner Collection', () => {
    it('must have unique licenseNumber, multikey specialties, and alphabetical sort', async () => {
      if (!isDBConnected) return;
      const indexes = await Practitioner.collection.indexes();

      // Unique licenseNumber and unique userId
      const licenseIndex = indexes.find((idx) => idx.key.licenseNumber === 1);
      expect(licenseIndex).toBeDefined();
      expect(licenseIndex.unique).toBe(true);

      const userIndex = indexes.find((idx) => idx.key.userId === 1);
      expect(userIndex).toBeDefined();
      expect(userIndex.unique).toBe(true);

      // Multikey index specialties + isActive
      const espIndex = indexes.find((idx) => idx.key.specialties === 1 && idx.key.isActive === 1);
      expect(espIndex).toBeDefined();

      // Compound index for sort by lastName and firstName
      const nameIndex = indexes.find((idx) => idx.key.lastName === 1 && idx.key.firstName === 1);
      expect(nameIndex).toBeDefined();
    });
  });

  describe('5. Schedule Collection', () => {
    it('must have compound indexes for practitioner and office collisions', async () => {
      if (!isDBConnected) return;
      const indexes = await Schedule.collection.indexes();

      // practitionerId + dayOfWeek + isActive
      const doctorScheduleIndex = indexes.find(
        (idx) => idx.key.practitionerId === 1 && idx.key.dayOfWeek === 1 && idx.key.isActive === 1
      );
      expect(doctorScheduleIndex).toBeDefined();

      // office + dayOfWeek + isActive
      const roomScheduleIndex = indexes.find(
        (idx) => idx.key.office === 1 && idx.key.dayOfWeek === 1 && idx.key.isActive === 1
      );
      expect(roomScheduleIndex).toBeDefined();
    });
  });

  describe('6. Appointment Collection (Concurrency and ESR Rule)', () => {
    it('must have all strategic indexes for concurrency, history, and availability', async () => {
      if (!isDBConnected) return;
      const indexes = await Appointment.collection.indexes();

      // 1. Partial unique index to prevent double booking
      const collisionIndex = indexes.find(
        (idx) => idx.key.practitionerId === 1 && idx.key.date === 1 && idx.key.startTime === 1
      );
      expect(collisionIndex).toBeDefined();
      expect(collisionIndex.unique).toBe(true);
      expect(collisionIndex.partialFilterExpression).toEqual({ status: APPOINTMENT_STATUS.BOOKED });

      // 2. Patient appointment history (ESR Rule: patientId -> sort date, startTime)
      const patientHistoryIndex = indexes.find(
        (idx) => idx.key.patientId === 1 && idx.key.date === -1 && idx.key.startTime === -1
      );
      expect(patientHistoryIndex).toBeDefined();

      // 3. Availability and free slot calculation
      const availabilityIndex = indexes.find(
        (idx) => idx.key.practitionerId === 1 && idx.key.date === 1 && idx.key.status === 1
      );
      expect(availabilityIndex).toBeDefined();

      // 4. Daily general operational grid
      const dailyGridIndex = indexes.find((idx) => idx.key.date === 1 && idx.key.startTime === 1);
      expect(dailyGridIndex).toBeDefined();
    });

    it('patient history queries must use the compound index (IXSCAN without in-memory sort)', async () => {
      if (!isDBConnected) return;
      const explainResult = await Appointment.find({
        patientId: '507f1f77bcf86cd799439011'
      })
        .sort({ date: -1, startTime: -1 })
        .explain('queryPlanner');

      const winningPlan = explainResult.queryPlanner.winningPlan;
      const planStr = JSON.stringify(winningPlan);
      expect(planStr).toContain('patientId_1_date_-1_startTime_-1');
      expect(winningPlan.stage).not.toBe('SORT');
    });
  });

  describe('7. Encounter Collection', () => {
    it('must have indexes for patient medical history and practitioner schedule', async () => {
      if (!isDBConnected) return;
      const indexes = await Encounter.collection.indexes();

      const patientIndex = indexes.find((idx) => idx.key.patientId === 1 && idx.key.date === -1);
      expect(patientIndex).toBeDefined();

      const practitionerIndex = indexes.find(
        (idx) => idx.key.practitionerId === 1 && idx.key.date === -1
      );
      expect(practitionerIndex).toBeDefined();

      const appointmentIndex = indexes.find((idx) => idx.key.appointmentId === 1);
      expect(appointmentIndex).toBeDefined();
    });
  });

  describe('8. MedicalProblem Collection', () => {
    it('must have indexes for patient problems, active status, category, and encounter link', async () => {
      if (!isDBConnected) return;
      const indexes = await MedicalProblem.collection.indexes();

      const patientActiveIndex = indexes.find(
        (idx) => idx.key.patientId === 1 && idx.key.isActive === 1 && idx.key.diagnosisDate === -1
      );
      expect(patientActiveIndex).toBeDefined();

      const categoryIndex = indexes.find(
        (idx) => idx.key.patientId === 1 && idx.key.category === 1
      );
      expect(categoryIndex).toBeDefined();

      const encounterIndex = indexes.find((idx) => idx.key.encounterId === 1);
      expect(encounterIndex).toBeDefined();
    });
  });
});
