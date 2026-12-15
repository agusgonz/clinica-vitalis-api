import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import { jest } from '@jest/globals';
import { config } from '../src/config/env.js';
import { connectDB, disconnectDB } from '../src/config/db.js';
import { User } from '../src/modules/auth/user.model.js';
import { Patient } from '../src/modules/patients/patient.model.js';
import { Practitioner } from '../src/modules/practitioners/practitioner.model.js';
import { Schedule } from '../src/modules/schedules/schedule.model.js';
import { Appointment } from '../src/modules/appointments/appointment.model.js';
import { Encounter } from '../src/modules/clinical/encounter.model.js';
import { MedicalProblem } from '../src/modules/clinical/medicalProblem.model.js';
import { ROLES } from '../src/constants/roles.js';
import { ensureAdminUser, runSeed } from '../src/scripts/seed.js';

const ROOT_DIR = path.resolve(new URL('.', import.meta.url).pathname, '..');
const SEED_SCRIPT_PATH = path.join(ROOT_DIR, 'src', 'scripts', 'seed.js');

describe('Test Suite: Admin-Only Database Seed', () => {
  describe('1. Static Contract & Architecture Verification', () => {
    it('seed.js must only reference User/ROLES and must not provision demo domain entities', () => {
      const source = fs.readFileSync(SEED_SCRIPT_PATH, 'utf-8');

      const forbiddenIdentifiers = [
        'ensureDemoPatient',
        'ensureDemoPractitioners',
        'ensureDemoSchedules',
        'ensureDemoClinicalData',
        'DEMO_PATIENT',
        'DEMO_PRACTITIONERS',
        'patient.model.js',
        'practitioner.model.js',
        'schedule.model.js',
        'appointment.model.js',
        'encounter.model.js',
        'medicalProblem.model.js'
      ];

      for (const token of forbiddenIdentifiers) {
        expect(source).not.toContain(token);
      }

      expect(source).toContain('ensureAdminUser');
      expect(source).toContain('runSeed');
    });
  });

  describe('2. Unit Tests (Mocked DB & User Model)', () => {
    const originalEnv = config.nodeEnv;
    const originalAdmin = { ...config.initialAdmin };

    afterEach(() => {
      jest.restoreAllMocks();
      config.nodeEnv = originalEnv;
      config.initialAdmin = { ...originalAdmin };
    });

    it('ensureAdminUser must create a new active admin using normalized email and password from config.initialAdmin', async () => {
      config.initialAdmin = {
        email: '  CustomAdmin@Vitalis.com ',
        password: 'SuperSecretAdminPass!2026'
      };

      jest.spyOn(User, 'findOne').mockResolvedValue(null);
      const createSpy = jest.spyOn(User, 'create').mockImplementation(async (doc) => ({
        _id: 'mock-admin-id',
        ...doc
      }));

      const result = await ensureAdminUser();

      expect(User.findOne).toHaveBeenCalledWith({ email: 'customadmin@vitalis.com' });
      expect(createSpy).toHaveBeenCalledWith({
        email: 'customadmin@vitalis.com',
        password: 'SuperSecretAdminPass!2026',
        role: ROLES.ADMIN,
        isActive: true
      });
      expect(result.status).toBe('created');
      expect(result.adminEmail).toBe('customadmin@vitalis.com');
      expect(result).not.toHaveProperty('adminPassword');
    });

    it('ensureAdminUser must be idempotent when active admin already exists', async () => {
      config.initialAdmin = {
        email: 'admin@vitalis.com',
        password: 'SuperSecretAdminPass!2026'
      };

      const saveMock = jest.fn();
      jest.spyOn(User, 'findOne').mockResolvedValue({
        email: 'admin@vitalis.com',
        role: ROLES.ADMIN,
        isActive: true,
        save: saveMock
      });
      const createSpy = jest.spyOn(User, 'create');

      const result = await ensureAdminUser();

      expect(createSpy).not.toHaveBeenCalled();
      expect(saveMock).not.toHaveBeenCalled();
      expect(result.status).toBe('existing');
    });

    it('ensureAdminUser must restore admin role and active status when existing user was demoted or deactivated', async () => {
      config.initialAdmin = {
        email: 'admin@vitalis.com',
        password: 'SuperSecretAdminPass!2026'
      };

      const existingUser = {
        email: 'admin@vitalis.com',
        role: ROLES.PATIENT,
        isActive: false,
        save: jest.fn().mockResolvedValue(undefined)
      };

      jest.spyOn(User, 'findOne').mockResolvedValue(existingUser);
      const createSpy = jest.spyOn(User, 'create');

      const result = await ensureAdminUser();

      expect(createSpy).not.toHaveBeenCalled();
      expect(existingUser.role).toBe(ROLES.ADMIN);
      expect(existingUser.isActive).toBe(true);
      expect(existingUser.save).toHaveBeenCalledTimes(1);
      expect(result.status).toBe('updated');
    });

    it.each(['development', 'production'])(
      'runSeed in NODE_ENV=%s must provision only admin, never log plaintext password, and disconnect cleanly',
      async (envName) => {
        config.nodeEnv = envName;
        config.initialAdmin = {
          email: 'env-admin@vitalis.com',
          password: 'SensitivePasswordValue!999'
        };

        jest.spyOn(mongoose, 'connect').mockResolvedValue({
          connection: { host: 'localhost', name: 'clinica_vitalis_test' }
        });
        const disconnectSpy = jest.spyOn(mongoose, 'disconnect').mockResolvedValue(undefined);
        Object.defineProperty(mongoose.connection, 'readyState', {
          configurable: true,
          get: () => 1
        });

        jest.spyOn(User, 'findOne').mockResolvedValue(null);
        jest.spyOn(User, 'create').mockImplementation(async (doc) => ({ _id: 'admin-1', ...doc }));
        const patientCreateSpy = jest.spyOn(Patient, 'create');
        const practitionerCreateSpy = jest.spyOn(Practitioner, 'create');
        const scheduleCreateSpy = jest.spyOn(Schedule, 'create');
        const appointmentCreateSpy = jest.spyOn(Appointment, 'create');
        const encounterCreateSpy = jest.spyOn(Encounter, 'create');
        const problemCreateSpy = jest.spyOn(MedicalProblem, 'create');

        const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {});

        try {
          await runSeed();

          expect(exitSpy).not.toHaveBeenCalled();
          expect(errorSpy).not.toHaveBeenCalled();
          expect(disconnectSpy).toHaveBeenCalledTimes(1);

          expect(patientCreateSpy).not.toHaveBeenCalled();
          expect(practitionerCreateSpy).not.toHaveBeenCalled();
          expect(scheduleCreateSpy).not.toHaveBeenCalled();
          expect(appointmentCreateSpy).not.toHaveBeenCalled();
          expect(encounterCreateSpy).not.toHaveBeenCalled();
          expect(problemCreateSpy).not.toHaveBeenCalled();

          const allPrintedOutput = logSpy.mock.calls.flat().join('\n');
          expect(allPrintedOutput).toContain('env-admin@vitalis.com');
          expect(allPrintedOutput).toContain(ROLES.ADMIN);
          expect(allPrintedOutput).not.toContain('SensitivePasswordValue!999');
        } finally {
          delete mongoose.connection.readyState;
        }
      }
    );

    it('runSeed must exit with code 1 when database connection fails', async () => {
      jest.spyOn(mongoose, 'connect').mockRejectedValue(new Error('Connection refused'));
      jest.spyOn(console, 'log').mockImplementation(() => {});
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {});
      const findOneSpy = jest.spyOn(User, 'findOne');

      await runSeed();

      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(errorSpy).toHaveBeenCalled();
      expect(findOneSpy).not.toHaveBeenCalled();
    });

    it('ensureAdminUser must throw when INITIAL_ADMIN_EMAIL or INITIAL_ADMIN_PASSWORD is missing', async () => {
      const prevEmail = process.env.INITIAL_ADMIN_EMAIL;
      const prevPassword = process.env.INITIAL_ADMIN_PASSWORD;
      delete process.env.INITIAL_ADMIN_EMAIL;
      delete process.env.INITIAL_ADMIN_PASSWORD;
      config.initialAdmin = { email: undefined, password: undefined };

      const findOneSpy = jest.spyOn(User, 'findOne');
      const createSpy = jest.spyOn(User, 'create');

      try {
        await expect(ensureAdminUser()).rejects.toThrow(
          'Missing INITIAL_ADMIN_EMAIL or INITIAL_ADMIN_PASSWORD'
        );
        expect(findOneSpy).not.toHaveBeenCalled();
        expect(createSpy).not.toHaveBeenCalled();
      } finally {
        if (prevEmail !== undefined) process.env.INITIAL_ADMIN_EMAIL = prevEmail;
        if (prevPassword !== undefined) process.env.INITIAL_ADMIN_PASSWORD = prevPassword;
      }
    });

    it('runSeed must exit with code 1 and still disconnect when ensureAdminUser throws', async () => {
      config.initialAdmin = {
        email: 'admin-test@vitalis.com',
        password: 'TestPassword123!'
      };
      jest.spyOn(mongoose, 'connect').mockResolvedValue({
        connection: { host: 'localhost', name: 'clinica_vitalis_test' }
      });
      const disconnectSpy = jest.spyOn(mongoose, 'disconnect').mockResolvedValue(undefined);
      Object.defineProperty(mongoose.connection, 'readyState', {
        configurable: true,
        get: () => 1
      });

      jest.spyOn(User, 'findOne').mockRejectedValue(new Error('Unexpected DB failure'));
      jest.spyOn(console, 'log').mockImplementation(() => {});
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {});

      try {
        await runSeed();

        expect(exitSpy).toHaveBeenCalledWith(1);
        expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Unexpected DB failure'));
        expect(disconnectSpy).toHaveBeenCalledTimes(1);
      } finally {
        delete mongoose.connection.readyState;
      }
    });
  });

  describe('3. Integration Tests (Real Test Database when Available)', () => {
    const TEST_ADMIN_EMAIL = 'seed-test-admin@vitalis-seed-test.com';
    const TEST_ADMIN_PASSWORD = 'SeedIntegrationPass!2026';
    const originalEnv = config.nodeEnv;
    const originalAdmin = { ...config.initialAdmin };
    let isDBConnected = false;

    const cleanupSeedFixture = async () => {
      await User.deleteMany({ email: TEST_ADMIN_EMAIL });
    };

    beforeAll(async () => {
      const conn = await connectDB();
      if (conn) {
        isDBConnected = true;
        await cleanupSeedFixture();
      }
    });

    afterEach(async () => {
      jest.restoreAllMocks();
      config.nodeEnv = originalEnv;
      config.initialAdmin = { ...originalAdmin };
    });

    afterAll(async () => {
      if (isDBConnected) {
        const conn = await connectDB();
        if (conn) {
          await cleanupSeedFixture();
          await disconnectDB();
        }
      }
    });

    it('runSeed in development and production must create only the configured admin in MongoDB and remain idempotent', async () => {
      if (!isDBConnected) return;

      config.initialAdmin = {
        email: TEST_ADMIN_EMAIL,
        password: TEST_ADMIN_PASSWORD
      };

      const initialCounts = await Promise.all([
        Patient.countDocuments(),
        Practitioner.countDocuments(),
        Schedule.countDocuments(),
        Appointment.countDocuments(),
        Encounter.countDocuments(),
        MedicalProblem.countDocuments()
      ]);

      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

      // First run in development
      config.nodeEnv = 'development';
      await runSeed();

      // Re-connect for assertions since runSeed disconnects at the end
      await connectDB();

      const adminAfterDev = await User.findOne({ email: TEST_ADMIN_EMAIL }).select('+password');
      expect(adminAfterDev).not.toBeNull();
      expect(adminAfterDev.role).toBe(ROLES.ADMIN);
      expect(adminAfterDev.isActive).toBe(true);
      await expect(adminAfterDev.comparePassword(TEST_ADMIN_PASSWORD)).resolves.toBe(true);

      // Second run in production (idempotency check)
      config.nodeEnv = 'production';
      await runSeed();
      await connectDB();

      const matchingAdmins = await User.find({ email: TEST_ADMIN_EMAIL });
      expect(matchingAdmins).toHaveLength(1);

      const finalCounts = await Promise.all([
        Patient.countDocuments(),
        Practitioner.countDocuments(),
        Schedule.countDocuments(),
        Appointment.countDocuments(),
        Encounter.countDocuments(),
        MedicalProblem.countDocuments()
      ]);

      expect(finalCounts).toEqual(initialCounts);
      expect(errorSpy).not.toHaveBeenCalled();

      const allOutput = logSpy.mock.calls.flat().join('\n');
      expect(allOutput).toContain(TEST_ADMIN_EMAIL);
      expect(allOutput).not.toContain(TEST_ADMIN_PASSWORD);
    });
  });
});
