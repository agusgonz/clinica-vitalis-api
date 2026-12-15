import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { jest } from '@jest/globals';
import app from '../src/app.js';
import v1Routes from '../src/routes/index.js';
import { config } from '../src/config/env.js';
import { connectDB, disconnectDB, getDBStatus } from '../src/config/db.js';
import { startServer, createShutdownHandler } from '../src/server.js';
import jestConfig from '../jest.config.js';
import { DEFAULT_TEST_MONGODB_URI, extractMongoDatabaseName } from './setup/env.setup.js';
import { User } from '../src/modules/auth/user.model.js';
import { RefreshToken } from '../src/modules/auth/refreshToken.model.js';
import { Patient } from '../src/modules/patients/patient.model.js';
import { Practitioner } from '../src/modules/practitioners/practitioner.model.js';
import { Schedule } from '../src/modules/schedules/schedule.model.js';
import { Appointment } from '../src/modules/appointments/appointment.model.js';
import { Encounter } from '../src/modules/clinical/encounter.model.js';
import { MedicalProblem } from '../src/modules/clinical/medicalProblem.model.js';
import * as authService from '../src/modules/auth/auth.service.js';
import * as appointmentService from '../src/modules/appointments/appointment.service.js';
import * as encounterService from '../src/modules/clinical/encounter.service.js';
import * as scheduleService from '../src/modules/schedules/schedule.service.js';
import * as patientService from '../src/modules/patients/patient.service.js';
import * as practitionerService from '../src/modules/practitioners/practitioner.service.js';
import { errorHandler, notFoundHandler } from '../src/middlewares/error.middleware.js';
import {
  REDACTED_VALUE,
  SENSITIVE_FIELDS,
  isSensitiveKey,
  sanitizeData,
  sanitizeUrl,
  sanitizeLogText
} from '../src/middlewares/logger.middleware.js';
import { ApiError } from '../src/utils/apiError.js';
import { signAccessToken } from '../src/utils/jwt.js';
import { ROLES } from '../src/constants/roles.js';
import { APPOINTMENT_STATUS } from '../src/constants/appointmentStatus.js';
import { PROBLEM_CATEGORIES } from '../src/constants/problemCategories.js';

const ROOT_DIR = path.resolve(new URL('.', import.meta.url).pathname, '..');
const TESTS_DIR = path.join(ROOT_DIR, 'tests');
const MODULES_DIR = path.join(ROOT_DIR, 'src', 'modules');
const DEV_DATABASE_NAME = 'clinica_vitalis';

const listTestFiles = () => fs.readdirSync(TESTS_DIR).filter((file) => file.endsWith('.test.js'));

describe('Test Suite: Comprehensive QA, Verification & Sign-off', () => {
  let isDBConnected = false;

  beforeAll(async () => {
    const conn = await connectDB();
    if (conn) {
      isDBConnected = true;
    }
  });

  afterAll(async () => {
    if (isDBConnected) {
      await disconnectDB();
    }
  });

  describe('1. Full Automated Test Suite Execution', () => {
    it('must run with NODE_ENV=test in both process.env and Zod-validated config', () => {
      expect(process.env.NODE_ENV).toBe('test');
      expect(config.nodeEnv).toBe('test');
    });

    it('must target an isolated *_test database and never the development database', () => {
      const dbName = extractMongoDatabaseName(config.mongodbUri);
      expect(dbName.endsWith('_test')).toBe(true);
      expect(dbName).not.toBe(DEV_DATABASE_NAME);

      const expectedUri = process.env.MONGODB_URI_TEST || DEFAULT_TEST_MONGODB_URI;
      expect(config.mongodbUri).toBe(expectedUri);
    });

    it('active Mongoose connection must be established against the test database', () => {
      if (!isDBConnected) return;
      expect(mongoose.connection.readyState).toBe(1);
      expect(mongoose.connection.name.endsWith('_test')).toBe(true);
      expect(mongoose.connection.name).not.toBe(DEV_DATABASE_NAME);
    });

    it('health check must report test environment and database connection status', async () => {
      const res = await request(app).get('/api/v1/health');

      expect(res.statusCode).toBe(200);
      expect(res.body.status).toBe('success');
      expect(res.body.data.environment).toBe('test');
      if (isDBConnected) {
        expect(res.body.data.database.status).toBe('connected');
      } else {
        expect(res.body.data.database.status).toBe('disconnected');
      }
    });

    it('jest.config.js must load environment setup, run suites serially, and define an ample timeout', () => {
      expect(jestConfig.testEnvironment).toBe('node');
      expect(jestConfig.testMatch).toEqual(['**/tests/**/*.test.js']);
      expect(jestConfig.setupFiles).toEqual(['<rootDir>/tests/setup/env.setup.js']);
      expect(jestConfig.maxWorkers).toBe(1);
      expect(jestConfig.testTimeout).toBeGreaterThanOrEqual(10000);
    });

    it('the "npm test" script must invoke Jest with native ES module support', () => {
      const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf-8'));

      expect(pkg.type).toBe('module');
      expect(pkg.scripts.test).toContain('--experimental-vm-modules');
      expect(pkg.scripts.test).toContain('node_modules/jest/bin/jest.js');
    });

    it('dedicated test file must exist for every domain module and cross-cutting concern', () => {
      const expectedSuites = [
        'health.test.js', // Setup, health probes & base server
        'auth.test.js', // Authentication, JWT rotation & RBAC
        'patients.test.js', // Patient registry & demographics
        'practitioners.test.js', // Healthcare practitioners & licenses
        'schedules.test.js', // Medical availability & slot calculation
        'appointments-concurrency.test.js', // Atomic appointment concurrency
        'clinical.test.js', // Electronic health record (SOAP & vitals)
        'database-indexes.test.js', // MongoDB compound & partial indexes
        'qa.test.js', // Comprehensive QA & OpenAPI contract
        'enums.test.js', // Domain enums validation
        'routes.test.js', // REST routes & legacy deprecation
        'aws-deploy.test.js', // AWS EC2 / ALB deployment readiness
        'notifications.test.js', // Firebase Cloud Messaging push notifications
        'practitioner-appointments.test.js', // Practitioner schedule & cancellation
        'seed.test.js', // Idempotent admin database seed
        'seed-demo.test.js' // Idempotent demo dataset CLI seed
      ];

      const testFiles = listTestFiles();
      expectedSuites.forEach((suite) => {
        expect(testFiles).toContain(suite);
      });
    });

    it('every functional module in src/modules must be covered by at least one test suite', () => {
      const modules = fs
        .readdirSync(MODULES_DIR, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);

      const testSources = listTestFiles()
        .map((file) => fs.readFileSync(path.join(TESTS_DIR, file), 'utf-8'))
        .join('\n');

      // The health module is exercised via HTTP (GET /api/v1/health) without importing its files
      const httpCoveredModules = { health: '/api/v1/health' };

      const uncoveredModules = modules.filter((moduleName) => {
        const importedInTests = testSources.includes(`src/modules/${moduleName}/`);
        const coveredByHttp =
          httpCoveredModules[moduleName] && testSources.includes(httpCoveredModules[moduleName]);
        return !importedInTests && !coveredByHttp;
      });

      expect(modules.length).toBeGreaterThan(0);
      expect(uncoveredModules).toEqual([]);
    });
  });

  describe('2. Critical Business Logic Coverage Audit', () => {
    const QA_EMAIL_DOMAIN = '@vitalis-qa-test.com';
    const QA_EMAIL_REGEX = /@vitalis-qa-test\.com$/;
    const QA_DNIS = ['70000001', '70000002', '70000003'];
    const QA_LICENSES = ['MN-QA-901', 'MN-QA-902', 'MN-QA-903'];
    const QA_PASSWORD = 'Password123!';
    const APPOINTMENT_DATE = '2027-03-01'; // Day with configured schedule for QA practitioner
    const NO_SCHEDULE_DATE = '2027-03-02'; // Day without configured schedule

    const newId = () => new mongoose.Types.ObjectId().toString();
    const weekdayOf = (dateStr) => {
      const [year, month, day] = dateStr.split('-').map(Number);
      return new Date(year, month - 1, day).getDay();
    };
    const utcDate = (dateStr) => new Date(`${dateStr}T00:00:00.000Z`);
    const mockResponse = () => {
      const res = {};
      res.status = jest.fn().mockReturnValue(res);
      res.json = jest.fn().mockReturnValue(res);
      return res;
    };

    let patientUser;
    let patient;
    let otherPatient;
    let doctorUser;
    let doctor;
    let inactiveDoctorUser;
    let inactiveDoctor;
    let schedule;
    let patientSession;
    let practitionerSession;
    const adminSession = { id: newId(), role: ROLES.ADMIN };

    const cleanupQaFixtures = async () => {
      if (!isDBConnected) return;
      const [patients, practitioners, users] = await Promise.all([
        Patient.find({ dni: { $in: QA_DNIS } }).select('_id'),
        Practitioner.find({ licenseNumber: { $in: QA_LICENSES } }).select('_id'),
        User.find({ email: QA_EMAIL_REGEX }).select('_id')
      ]);
      const patientIds = patients.map((doc) => doc._id);
      const practitionerIds = practitioners.map((doc) => doc._id);
      const ownership = {
        $or: [{ patientId: { $in: patientIds } }, { practitionerId: { $in: practitionerIds } }]
      };

      await Promise.all([
        Encounter.deleteMany(ownership),
        MedicalProblem.deleteMany(ownership),
        Appointment.deleteMany(ownership),
        Schedule.deleteMany({ practitionerId: { $in: practitionerIds } }),
        RefreshToken.deleteMany({ userId: { $in: users.map((doc) => doc._id) } })
      ]);
      await Promise.all([
        Patient.deleteMany({ _id: { $in: patientIds } }),
        Practitioner.deleteMany({ _id: { $in: practitionerIds } }),
        User.deleteMany({ email: QA_EMAIL_REGEX })
      ]);
    };

    beforeAll(async () => {
      if (!isDBConnected) return;
      await cleanupQaFixtures();
      await Appointment.syncIndexes();

      patientUser = await User.create({
        email: `patient${QA_EMAIL_DOMAIN}`,
        password: QA_PASSWORD,
        role: ROLES.PATIENT,
        profileModel: 'Patient'
      });
      patient = await Patient.create({
        dni: QA_DNIS[0],
        firstName: 'Ana',
        lastName: 'Quality',
        birthDate: new Date('1990-04-10'),
        gender: 'F',
        phone: '2614000001',
        address: '1 QA Street',
        userId: patientUser._id
      });
      patientUser.profileId = patient._id;
      await patientUser.save();

      otherPatient = await Patient.create({
        dni: QA_DNIS[1],
        firstName: 'Luis',
        lastName: 'Other',
        birthDate: new Date('1982-09-21'),
        gender: 'M'
      });

      doctorUser = await User.create({
        email: `practitioner${QA_EMAIL_DOMAIN}`,
        password: QA_PASSWORD,
        role: ROLES.PRACTITIONER,
        profileModel: 'Practitioner'
      });
      doctor = await Practitioner.create({
        userId: doctorUser._id,
        licenseNumber: QA_LICENSES[0],
        firstName: 'Bruno',
        lastName: 'Auditor',
        specialties: ['Internal Medicine']
      });
      doctorUser.profileId = doctor._id;
      await doctorUser.save();

      inactiveDoctorUser = await User.create({
        email: `inactive${QA_EMAIL_DOMAIN}`,
        password: QA_PASSWORD,
        role: ROLES.PRACTITIONER
      });
      inactiveDoctor = await Practitioner.create({
        userId: inactiveDoctorUser._id,
        licenseNumber: QA_LICENSES[1],
        firstName: 'Ines',
        lastName: 'Inactive',
        specialties: ['Pediatrics'],
        isActive: false
      });

      schedule = await Schedule.create({
        practitionerId: doctor._id,
        dayOfWeek: weekdayOf(APPOINTMENT_DATE),
        startTime: '08:00',
        endTime: '12:00',
        office: 'QA Office 1'
      });

      patientSession = {
        id: patientUser._id.toString(),
        role: ROLES.PATIENT,
        profileId: patient._id.toString(),
        patientId: patient._id.toString()
      };
      practitionerSession = {
        id: doctorUser._id.toString(),
        role: ROLES.PRACTITIONER,
        profileId: doctor._id.toString()
      };
    });

    afterAll(async () => {
      await cleanupQaFixtures();
    });

    describe('2.1 Coverage threshold configuration', () => {
      it('jest.config.js must enforce at least 80% statements, branches, functions and lines on critical logic', () => {
        expect(jestConfig.coverageProvider).toBe('v8');
        expect(jestConfig.collectCoverageFrom).toEqual([
          'src/**/*.js',
          '!src/server.js',
          '!src/scripts/**'
        ]);

        const criticalScopes = [
          'global',
          './src/modules/**/*.service.js',
          './src/middlewares/**/*.js',
          './src/utils/**/*.js'
        ];

        criticalScopes.forEach((scope) => {
          const threshold = jestConfig.coverageThreshold[scope];
          expect(threshold).toBeDefined();
          ['statements', 'branches', 'functions', 'lines'].forEach((metric) => {
            expect(threshold[metric]).toBeGreaterThanOrEqual(80);
          });
        });
      });

      it('must expose the "npm run test:coverage" script and exclude coverage/ from git', () => {
        const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf-8'));
        const gitignore = fs.readFileSync(path.join(ROOT_DIR, '.gitignore'), 'utf-8');

        expect(pkg.scripts['test:coverage']).toContain('--experimental-vm-modules');
        expect(pkg.scripts['test:coverage']).toContain('--coverage');
        expect(gitignore.split(/\r?\n/)).toContain('coverage/');
      });
    });

    describe('2.2 Authentication service (auth.service)', () => {
      it('registerPatient must respond 409 if the DNI already has a linked user account', async () => {
        if (!isDBConnected) return;
        await expect(
          authService.registerPatient({
            email: `duplicate${QA_EMAIL_DOMAIN}`,
            password: QA_PASSWORD,
            dni: patient.dni,
            firstName: 'Ana',
            lastName: 'Quality',
            birthDate: '1990-04-10',
            gender: 'F'
          })
        ).rejects.toMatchObject({ statusCode: 409 });
      });

      it('registerPatient must link an administratively preloaded patient and update contact details', async () => {
        if (!isDBConnected) return;
        const registryPatient = await Patient.create({
          dni: QA_DNIS[2],
          firstName: 'Carla',
          lastName: 'Registry',
          birthDate: new Date('1988-02-02'),
          gender: 'F'
        });

        const result = await authService.registerPatient({
          email: `registry${QA_EMAIL_DOMAIN}`,
          password: QA_PASSWORD,
          dni: QA_DNIS[2],
          firstName: 'Carla',
          lastName: 'Registry',
          birthDate: '1988-02-02',
          gender: 'F',
          phone: '2614999999',
          address: '456 New Address'
        });

        expect(result.user.patientId.toString()).toBe(registryPatient._id.toString());
        expect(result.tokens.accessToken).toBeDefined();

        const reloaded = await Patient.findById(registryPatient._id);
        expect(reloaded.userId.toString()).toBe(result.user.id.toString());
        expect(reloaded.phone).toBe('2614999999');
        expect(reloaded.address).toBe('456 New Address');
      });

      it('login must respond 401 for non-existent email or deactivated user', async () => {
        if (!isDBConnected) return;
        await expect(
          authService.login({ email: `nonexistent${QA_EMAIL_DOMAIN}`, password: QA_PASSWORD })
        ).rejects.toMatchObject({ statusCode: 401 });

        await User.updateOne({ _id: inactiveDoctorUser._id }, { isActive: false });
        await expect(
          authService.login({ email: inactiveDoctorUser.email, password: QA_PASSWORD })
        ).rejects.toMatchObject({ statusCode: 401 });
      });

      it('refreshSession must respond 401 for invalid signature or user deactivated after token issuance', async () => {
        if (!isDBConnected) return;
        await expect(authService.refreshSession('tampered.token.signature')).rejects.toMatchObject({
          statusCode: 401,
          message: 'Invalid or expired refresh token'
        });

        const { tokens } = await authService.login({
          email: doctorUser.email,
          password: QA_PASSWORD
        });
        await User.updateOne({ _id: doctorUser._id }, { isActive: false });
        try {
          await expect(authService.refreshSession(tokens.refreshToken)).rejects.toMatchObject({
            statusCode: 401,
            message: 'User not found or inactive'
          });
        } finally {
          await User.updateOne({ _id: doctorUser._id }, { isActive: true });
        }
      });

      it('logout without token must be a no-op and getMe must resolve practitioner profile or respond 404', async () => {
        await expect(authService.logout(undefined)).resolves.toBeUndefined();
        if (!isDBConnected) return;
        await expect(authService.getMe(newId())).rejects.toMatchObject({ statusCode: 404 });

        const me = await authService.getMe(doctorUser._id);
        expect(me.profileModel).toBe('Practitioner');
        expect(me.profile.licenseNumber).toBe(QA_LICENSES[0]);
      });
    });

    describe('2.3 Appointments service (appointment.service)', () => {
      const baseAppt = () => ({
        practitionerId: doctor._id.toString(),
        date: APPOINTMENT_DATE,
        startTime: '08:00',
        endTime: '08:30'
      });
      let bookedAppt;
      let secondAppt;

      it('createAppointment must reject patient without profile (400), admin without patientId (400), and disallowed roles (403)', async () => {
        if (!isDBConnected) return;
        await expect(
          appointmentService.createAppointment(baseAppt(), { role: ROLES.PATIENT, patientId: null })
        ).rejects.toMatchObject({ statusCode: 400 });
        await expect(
          appointmentService.createAppointment(baseAppt(), adminSession)
        ).rejects.toMatchObject({ statusCode: 400 });
        await expect(
          appointmentService.createAppointment(baseAppt(), practitionerSession)
        ).rejects.toMatchObject({ statusCode: 403 });
      });

      it('createAppointment must respond 404 for non-existent patient/practitioner and 400 for inactive practitioner', async () => {
        if (!isDBConnected) return;
        await expect(
          appointmentService.createAppointment({ ...baseAppt(), patientId: newId() }, adminSession)
        ).rejects.toMatchObject({ statusCode: 404 });
        await expect(
          appointmentService.createAppointment(
            { ...baseAppt(), practitionerId: newId() },
            patientSession
          )
        ).rejects.toMatchObject({ statusCode: 404 });
        await expect(
          appointmentService.createAppointment(
            { ...baseAppt(), practitionerId: inactiveDoctor._id.toString() },
            patientSession
          )
        ).rejects.toMatchObject({ statusCode: 400 });
      });

      it('createAppointment must resolve office from schedule (or "General Office") and default specialty', async () => {
        if (!isDBConnected) return;
        bookedAppt = await appointmentService.createAppointment(baseAppt(), patientSession);
        expect(bookedAppt.office).toBe('QA Office 1');
        expect(bookedAppt.specialty).toBe('Internal Medicine');

        secondAppt = await appointmentService.createAppointment(
          { ...baseAppt(), date: NO_SCHEDULE_DATE },
          patientSession
        );
        expect(secondAppt.office).toBe('General Office');
      });

      it('createAppointment must propagate model validation errors unrelated to slot collisions', async () => {
        if (!isDBConnected) return;
        await expect(
          appointmentService.createAppointment(
            { ...baseAppt(), startTime: '99:99', endTime: '99:99' },
            patientSession
          )
        ).rejects.toMatchObject({ name: 'ValidationError' });
      });

      it('getMyAppointments and getAllAppointments must apply status, date, practitioner and patient filters', async () => {
        if (!isDBConnected) return;
        const mine = await appointmentService.getMyAppointments(patient._id, {
          status: APPOINTMENT_STATUS.BOOKED
        });
        expect(mine.total).toBeGreaterThanOrEqual(2);
        expect(mine.appointments.every((appt) => appt.status === APPOINTMENT_STATUS.BOOKED)).toBe(
          true
        );

        const grid = await appointmentService.getAllAppointments({
          date: APPOINTMENT_DATE,
          practitionerId: doctor._id.toString(),
          patientId: patient._id.toString(),
          status: APPOINTMENT_STATUS.BOOKED
        });
        expect(grid.total).toBe(1);
        expect(grid.appointments[0]._id.toString()).toBe(bookedAppt._id.toString());
      });

      it('cancelAppointment must respond 404 if missing, 403 for patient without profile, and 400 if already attended or cancelled', async () => {
        if (!isDBConnected) return;
        await expect(
          appointmentService.cancelAppointment(newId(), adminSession)
        ).rejects.toMatchObject({ statusCode: 404 });
        await expect(
          appointmentService.cancelAppointment(bookedAppt._id, {
            role: ROLES.PATIENT,
            patientId: null
          })
        ).rejects.toMatchObject({ statusCode: 403 });

        const attendedAppt = await Appointment.create({
          patientId: patient._id,
          practitionerId: doctor._id,
          specialty: 'Internal Medicine',
          office: 'QA Office 1',
          date: utcDate(APPOINTMENT_DATE),
          startTime: '11:00',
          endTime: '11:30',
          status: APPOINTMENT_STATUS.ATTENDED
        });
        await expect(
          appointmentService.cancelAppointment(attendedAppt._id, adminSession)
        ).rejects.toMatchObject({ statusCode: 400 });

        const cancelled = await appointmentService.cancelAppointment(bookedAppt._id, adminSession);
        expect(cancelled.status).toBe(APPOINTMENT_STATUS.CANCELLED);

        await expect(
          appointmentService.cancelAppointment(bookedAppt._id, adminSession)
        ).rejects.toMatchObject({ statusCode: 400 });
      });

      it('updateAppointment must respond 404 for missing appointment/practitioner and 400 for inactive practitioner', async () => {
        if (!isDBConnected) return;
        await expect(appointmentService.updateAppointment(newId(), {})).rejects.toMatchObject({
          statusCode: 404
        });
        await expect(
          appointmentService.updateAppointment(secondAppt._id, { practitionerId: newId() })
        ).rejects.toMatchObject({ statusCode: 404 });
        await expect(
          appointmentService.updateAppointment(secondAppt._id, {
            practitionerId: inactiveDoctor._id.toString()
          })
        ).rejects.toMatchObject({ statusCode: 400 });
      });

      it('updateAppointment must reschedule all fields and propagate non-collision validation errors', async () => {
        if (!isDBConnected) return;
        const updated = await appointmentService.updateAppointment(secondAppt._id, {
          practitionerId: doctor._id.toString(),
          date: '2027-03-03',
          startTime: '10:00',
          endTime: '10:30',
          office: 'QA Office 2',
          specialty: 'Preventive Medicine',
          status: APPOINTMENT_STATUS.CANCELLED
        });

        expect(updated.date.toISOString()).toBe(utcDate('2027-03-03').toISOString());
        expect(updated.startTime).toBe('10:00');
        expect(updated.endTime).toBe('10:30');
        expect(updated.office).toBe('QA Office 2');
        expect(updated.specialty).toBe('Preventive Medicine');
        expect(updated.status).toBe(APPOINTMENT_STATUS.CANCELLED);

        await expect(
          appointmentService.updateAppointment(secondAppt._id, { startTime: '99:99' })
        ).rejects.toMatchObject({ name: 'ValidationError' });
      });
    });

    describe('2.4 Clinical service (encounter.service)', () => {
      let qaEncounter;

      it('createEncounter must use body practitionerId and respond 404 if practitioner or patient does not exist', async () => {
        if (!isDBConnected) return;
        await expect(
          encounterService.createEncounter(
            {
              practitionerId: newId(),
              patientId: patient._id.toString(),
              reasonForVisit: 'QA Checkup'
            },
            practitionerSession
          )
        ).rejects.toMatchObject({ statusCode: 404 });

        await expect(
          encounterService.createEncounter(
            {
              practitionerId: doctor._id.toString(),
              patientId: newId(),
              reasonForVisit: 'QA Checkup'
            },
            practitionerSession
          )
        ).rejects.toMatchObject({ statusCode: 404 });
      });

      it('createEncounter must respond 404 if appointment does not exist and 400 if it belongs to another patient', async () => {
        if (!isDBConnected) return;
        await expect(
          encounterService.createEncounter(
            {
              patientId: patient._id.toString(),
              appointmentId: newId(),
              reasonForVisit: 'QA Checkup'
            },
            practitionerSession
          )
        ).rejects.toMatchObject({ statusCode: 404 });

        const foreignAppt = await Appointment.create({
          patientId: otherPatient._id,
          practitionerId: doctor._id,
          specialty: 'Internal Medicine',
          office: 'QA Office 1',
          date: utcDate('2027-03-04'),
          startTime: '09:00',
          endTime: '09:30'
        });
        await expect(
          encounterService.createEncounter(
            {
              patientId: patient._id.toString(),
              appointmentId: foreignAppt._id.toString(),
              reasonForVisit: 'QA Checkup'
            },
            practitionerSession
          )
        ).rejects.toMatchObject({ statusCode: 400 });
      });

      it('createEncounter must resolve practitioner from session userId and respond 400 if no practitioner profile exists', async () => {
        if (!isDBConnected) return;
        qaEncounter = await encounterService.createEncounter(
          { patientId: patient._id.toString(), reasonForVisit: 'QA Walk-in Consultation' },
          { id: doctorUser._id.toString(), role: ROLES.PRACTITIONER }
        );
        expect(qaEncounter.practitionerId.toString()).toBe(doctor._id.toString());

        await expect(
          encounterService.createEncounter(
            { patientId: patient._id.toString(), reasonForVisit: 'QA Checkup' },
            { id: patientUser._id.toString(), role: ROLES.PRACTITIONER }
          )
        ).rejects.toMatchObject({ statusCode: 400 });
        await expect(
          encounterService.createEncounter(
            { patientId: patient._id.toString(), reasonForVisit: 'QA Checkup' },
            { role: ROLES.PRACTITIONER }
          )
        ).rejects.toMatchObject({ statusCode: 400 });
      });

      it('getEncounters must filter by practitioner and full calendar day (UTC)', async () => {
        if (!isDBConnected) return;
        const today = new Date().toISOString().slice(0, 10);
        const result = await encounterService.getEncounters({
          practitionerId: doctor._id.toString(),
          date: today
        });

        expect(result.encounters.map((enc) => enc._id.toString())).toContain(
          qaEncounter._id.toString()
        );
        expect(
          result.encounters.every(
            (enc) => enc.practitionerId._id.toString() === doctor._id.toString()
          )
        ).toBe(true);
      });

      it('createMedicalProblem must respond 404 for missing practitioner, 400 for foreign encounter, and record diagnosisDate', async () => {
        if (!isDBConnected) return;
        await expect(
          encounterService.createMedicalProblem(
            patient._id.toString(),
            {
              practitionerId: newId(),
              title: 'Arterial hypertension',
              category: PROBLEM_CATEGORIES.CHRONIC
            },
            practitionerSession
          )
        ).rejects.toMatchObject({ statusCode: 404 });

        const foreignEncounter = await Encounter.create({
          patientId: otherPatient._id,
          practitionerId: doctor._id,
          reasonForVisit: 'Another patient checkup'
        });
        await expect(
          encounterService.createMedicalProblem(
            patient._id.toString(),
            {
              encounterId: foreignEncounter._id.toString(),
              title: 'Arterial hypertension',
              category: PROBLEM_CATEGORIES.CHRONIC
            },
            practitionerSession
          )
        ).rejects.toMatchObject({ statusCode: 400 });

        const problem = await encounterService.createMedicalProblem(
          patient._id.toString(),
          {
            title: 'Arterial hypertension',
            category: PROBLEM_CATEGORIES.CHRONIC,
            diagnosisDate: '2026-01-15',
            isActive: false
          },
          practitionerSession
        );
        expect(problem.diagnosisDate.toISOString().startsWith('2026-01-15')).toBe(true);
        expect(problem.isActive).toBe(false);
      });

      it('getMedicalProblemsByPatient must respond 404 if patient does not exist and filter by active status', async () => {
        if (!isDBConnected) return;
        await expect(
          encounterService.getMedicalProblemsByPatient(newId(), {}, practitionerSession)
        ).rejects.toMatchObject({ statusCode: 404 });

        const inactiveProblems = await encounterService.getMedicalProblemsByPatient(
          patient._id.toString(),
          { isActive: false },
          practitionerSession
        );
        expect(inactiveProblems.length).toBeGreaterThanOrEqual(1);
        expect(inactiveProblems.every((problem) => problem.isActive === false)).toBe(true);
      });

      it('getMyMedicalHistory must resolve patient by userId, respond 400 without valid profile, and 404 if profile does not exist', async () => {
        if (!isDBConnected) return;
        const history = await encounterService.getMyMedicalHistory({
          id: patientUser._id.toString(),
          role: ROLES.PATIENT
        });
        expect(history.patient._id.toString()).toBe(patient._id.toString());

        await expect(
          encounterService.getMyMedicalHistory({ role: ROLES.PATIENT })
        ).rejects.toMatchObject({
          statusCode: 400
        });
        await expect(
          encounterService.getMyMedicalHistory({ role: ROLES.PATIENT, patientId: newId() })
        ).rejects.toMatchObject({ statusCode: 404 });
      });
    });

    describe('2.5 Schedules and availability service (schedule.service)', () => {
      it('createSchedule must reject overlapping slots on the same day sent in a single request with 400', async () => {
        if (!isDBConnected) return;
        await expect(
          scheduleService.createSchedule(doctor._id.toString(), [
            { dayOfWeek: 5, startTime: '14:00', endTime: '16:00', office: 'QA Office 3' },
            { dayOfWeek: 5, startTime: '15:00', endTime: '17:00', office: 'QA Office 3' }
          ])
        ).rejects.toMatchObject({ statusCode: 400 });
      });

      it('getAvailableSlots must respond 404 if missing, 400 if inactive, and [] if specialty is not offered', async () => {
        if (!isDBConnected) return;
        await expect(
          scheduleService.getAvailableSlots({ practitionerId: newId(), date: APPOINTMENT_DATE })
        ).rejects.toMatchObject({ statusCode: 404 });
        await expect(
          scheduleService.getAvailableSlots({
            practitionerId: inactiveDoctor._id.toString(),
            date: APPOINTMENT_DATE
          })
        ).rejects.toMatchObject({ statusCode: 400 });
        await expect(
          scheduleService.getAvailableSlots({
            practitionerId: doctor._id.toString(),
            date: APPOINTMENT_DATE,
            specialty: 'Neurosurgery'
          })
        ).resolves.toEqual([]);
      });

      it('getSchedulesByPractitionerId and deleteSchedule must respond 404 if missing, list schedules, and apply soft delete', async () => {
        if (!isDBConnected) return;
        await expect(scheduleService.getSchedulesByPractitionerId(newId())).rejects.toMatchObject({
          statusCode: 404
        });
        await expect(scheduleService.deleteSchedule(newId())).rejects.toMatchObject({
          statusCode: 404
        });

        const before = await scheduleService.getSchedulesByPractitionerId(doctor._id.toString());
        expect(before.map((item) => item._id.toString())).toContain(schedule._id.toString());

        const deleted = await scheduleService.deleteSchedule(schedule._id.toString());
        expect(deleted.isActive).toBe(false);

        const after = await scheduleService.getSchedulesByPractitionerId(doctor._id.toString());
        expect(after.map((item) => item._id.toString())).not.toContain(schedule._id.toString());
      });
    });

    describe('2.6 Patient and practitioner registry services', () => {
      it('getPatients must filter by partial DNI and updatePatient must respond 404 or normalize birthDate', async () => {
        if (!isDBConnected) return;
        const result = await patientService.getPatients({ dni: '7000000', limit: 50 });
        expect(result.patients.map((item) => item.dni)).toEqual(
          expect.arrayContaining([QA_DNIS[0], QA_DNIS[1]])
        );

        await expect(
          patientService.updatePatient(newId(), { firstName: 'Nobody' })
        ).rejects.toMatchObject({
          statusCode: 404
        });

        const updated = await patientService.updatePatient(otherPatient._id.toString(), {
          birthDate: '1985-05-05'
        });
        expect(updated.birthDate.toISOString().startsWith('1985-05-05')).toBe(true);
      });

      it('getPractitioners must filter by active status and updatePractitioner must respond 404 or change license number', async () => {
        if (!isDBConnected) return;
        const inactivePractitioners = await practitionerService.getPractitioners({
          isActive: false,
          limit: 100
        });
        expect(inactivePractitioners.practitioners.every((item) => item.isActive === false)).toBe(
          true
        );
        expect(inactivePractitioners.practitioners.map((item) => item._id.toString())).toContain(
          inactiveDoctor._id.toString()
        );

        await expect(
          practitionerService.updatePractitioner(newId(), { firstName: 'Nobody' })
        ).rejects.toMatchObject({
          statusCode: 404
        });

        const updated = await practitionerService.updatePractitioner(
          inactiveDoctor._id.toString(),
          {
            licenseNumber: QA_LICENSES[2]
          }
        );
        expect(updated.licenseNumber).toBe(QA_LICENSES[2]);
      });
    });

    describe('2.7 Cross-cutting middlewares and utilities', () => {
      it('errorHandler must apply defaults for empty messages, include stack in development, and support errors without stack', () => {
        const emptyMsgErr = new Error('');
        const resEmpty = mockResponse();
        errorHandler(emptyMsgErr, {}, resEmpty, () => {});
        expect(resEmpty.json.mock.calls[0][0].message).toBe('Internal server error');

        const prevEnv = config.nodeEnv;
        config.nodeEnv = 'development';
        try {
          const devRes = mockResponse();
          errorHandler(new Error('Dev error'), {}, devRes, () => {});
          expect(devRes.json.mock.calls[0][0]).toHaveProperty('stack');
        } finally {
          config.nodeEnv = prevEnv;
        }

        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        try {
          const noStackErr = { statusCode: 500, message: 'Direct 500 failure' };
          const noStackRes = mockResponse();
          errorHandler(noStackErr, {}, noStackRes, () => {});
          expect(noStackRes.status).toHaveBeenCalledWith(500);
          expect(errorSpy).toHaveBeenCalled();
        } finally {
          errorSpy.mockRestore();
        }
      });

      it('errorHandler must translate a ValidationError to 400 preserving details without exposing stack outside development', () => {
        const err = Object.assign(new Error('Invalid data'), {
          name: 'ValidationError',
          errors: [{ field: 'dni', message: 'Invalid DNI' }]
        });
        const res = mockResponse();

        errorHandler(err, {}, res, () => {});

        expect(res.status).toHaveBeenCalledWith(400);
        const body = res.json.mock.calls[0][0];
        expect(body).toMatchObject({
          status: 'fail',
          statusCode: 400,
          message: 'Invalid data',
          errors: [{ field: 'dni', message: 'Invalid DNI' }]
        });
        expect(body).not.toHaveProperty('stack');
      });

      it('errorHandler must respond generic 500 for unexpected errors and log them to console', () => {
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const err = new Error('Unhandled failure');
        const res = mockResponse();

        try {
          errorHandler(err, {}, res, () => {});

          expect(res.status).toHaveBeenCalledWith(500);
          expect(res.json.mock.calls[0][0]).toMatchObject({
            status: 'error',
            statusCode: 500,
            message: 'Unhandled failure'
          });
          expect(errorSpy).toHaveBeenCalled();
        } finally {
          errorSpy.mockRestore();
        }
      });

      it('errorHandler must respect statusCode of non-ApiError errors', () => {
        const err = Object.assign(new Error('Payload too large'), { statusCode: 413 });
        const res = mockResponse();

        errorHandler(err, {}, res, () => {});

        expect(res.status).toHaveBeenCalledWith(413);
        expect(res.json.mock.calls[0][0]).toMatchObject({
          status: 'fail',
          message: 'Payload too large'
        });
      });

      it('authenticate must distinguish an expired Access Token (401) from an invalid one (401)', async () => {
        const expiredToken = jwt.sign(
          {
            sub: patientUser
              ? patientUser._id.toString()
              : new mongoose.Types.ObjectId().toString(),
            email: 'test@vitalis-qa-test.com',
            role: ROLES.PATIENT,
            exp: Math.floor(Date.now() / 1000) - 60
          },
          config.jwt.accessSecret
        );

        const expiredRes = await request(app)
          .get('/api/v1/auth/me')
          .set('Authorization', `Bearer ${expiredToken}`);
        expect(expiredRes.statusCode).toBe(401);
        expect(expiredRes.body.message).toBe('Access token has expired');

        const invalidRes = await request(app)
          .get('/api/v1/auth/me')
          .set('Authorization', 'Bearer tampered.token');
        expect(invalidRes.statusCode).toBe(401);
        expect(invalidRes.body.message).toBe('Invalid access token');
      });

      it('ApiError must expose static factories with correct code, status and operational flag', () => {
        const cases = [
          [ApiError.badRequest(), 400, 'fail', 'Invalid request', true],
          [ApiError.unauthorized(), 401, 'fail', 'Unauthorized', true],
          [ApiError.forbidden(), 403, 'fail', 'Forbidden access', true],
          [ApiError.notFound(), 404, 'fail', 'Resource not found', true],
          [ApiError.internal(), 500, 'error', 'Internal server error', false]
        ];

        cases.forEach(([error, statusCode, status, message, isOperational]) => {
          expect(error).toBeInstanceOf(Error);
          expect(error).toMatchObject({ statusCode, status, message, isOperational });
        });

        expect(ApiError.badRequest('Invalid fields', [{ field: 'email' }]).errors).toEqual([
          { field: 'email' }
        ]);
      });
    });
  });

  describe('3. Strict Log Anonymization Compliance Audit', () => {
    const LOG_AUDIT_EMAIL_DOMAIN = '@vitalis-log-audit.com';
    const LOG_AUDIT_EMAIL_REGEX = /@vitalis-log-audit\.com$/;
    const LOG_AUDIT_DNI = '81234567';
    const LOG_AUDIT_LICENSE = 'MN-LOG-903';
    const SECRET_PASSWORD = 'SuperSecretPassword2026!';
    const SECRET_PHONE = '2615559988';
    const SECRET_ADDRESS = '742 Confidential Ave Floor 3';
    const SECRET_BIRTHDATE = '1987-11-23';
    const SECRET_REASON = 'CONFIDENTIAL_CLINICAL_REASON_SUSPECTED_PATHOLOGY';
    const SECRET_SUBJECTIVE = 'INTIMATE_PATIENT_SUBJECTIVE_NOTE_DO_NOT_LOG';
    const SECRET_OBJECTIVE = 'RESTRICTED_OBJECTIVE_PHYSICAL_EXAM_DO_NOT_LOG';
    const SECRET_ASSESSMENT = 'SENSITIVE_DIAGNOSTIC_ASSESSMENT_DO_NOT_LOG';
    const SECRET_PLAN = 'RESTRICTED_THERAPEUTIC_PRESCRIPTION_PLAN_DO_NOT_LOG';
    const SECRET_DIAGNOSIS = 'CONFIDENTIAL_CHRONIC_DIAGNOSIS_DO_NOT_LOG';

    let auditPatientUser;
    let auditPatient;
    let auditDoctorUser;
    let auditDoctor;
    let adminToken;
    let doctorToken;
    let patientToken;

    const cleanupLogAuditFixtures = async () => {
      if (!isDBConnected) return;
      const [patients, practitioners, users] = await Promise.all([
        Patient.find({ dni: LOG_AUDIT_DNI }).select('_id'),
        Practitioner.find({ licenseNumber: LOG_AUDIT_LICENSE }).select('_id'),
        User.find({ email: LOG_AUDIT_EMAIL_REGEX }).select('_id')
      ]);
      const patientIds = patients.map((doc) => doc._id);
      const practitionerIds = practitioners.map((doc) => doc._id);
      const ownership = {
        $or: [{ patientId: { $in: patientIds } }, { practitionerId: { $in: practitionerIds } }]
      };

      await Promise.all([
        Encounter.deleteMany(ownership),
        MedicalProblem.deleteMany(ownership),
        Appointment.deleteMany(ownership),
        RefreshToken.deleteMany({ userId: { $in: users.map((doc) => doc._id) } })
      ]);
      await Promise.all([
        Patient.deleteMany({ _id: { $in: patientIds } }),
        Practitioner.deleteMany({ _id: { $in: practitionerIds } }),
        User.deleteMany({ email: LOG_AUDIT_EMAIL_REGEX })
      ]);
    };

    beforeAll(async () => {
      if (!isDBConnected) return;
      await cleanupLogAuditFixtures();

      auditPatientUser = await User.create({
        email: `patient${LOG_AUDIT_EMAIL_DOMAIN}`,
        password: SECRET_PASSWORD,
        role: ROLES.PATIENT,
        profileModel: 'Patient'
      });
      auditPatient = await Patient.create({
        dni: LOG_AUDIT_DNI,
        firstName: 'Elena',
        lastName: 'Privacy',
        birthDate: new Date(SECRET_BIRTHDATE),
        gender: 'F',
        phone: SECRET_PHONE,
        address: SECRET_ADDRESS,
        userId: auditPatientUser._id
      });
      auditPatientUser.profileId = auditPatient._id;
      await auditPatientUser.save();

      auditDoctorUser = await User.create({
        email: `practitioner${LOG_AUDIT_EMAIL_DOMAIN}`,
        password: SECRET_PASSWORD,
        role: ROLES.PRACTITIONER,
        profileModel: 'Practitioner'
      });
      auditDoctor = await Practitioner.create({
        userId: auditDoctorUser._id,
        licenseNumber: LOG_AUDIT_LICENSE,
        firstName: 'Marcos',
        lastName: 'Stealth',
        specialties: ['Internal Medicine']
      });
      auditDoctorUser.profileId = auditDoctor._id;
      await auditDoctorUser.save();

      adminToken = signAccessToken({
        sub: new mongoose.Types.ObjectId().toString(),
        email: `admin${LOG_AUDIT_EMAIL_DOMAIN}`,
        role: ROLES.ADMIN
      });
      doctorToken = signAccessToken({
        sub: auditDoctorUser._id.toString(),
        email: auditDoctorUser.email,
        role: ROLES.PRACTITIONER,
        profileId: auditDoctor._id.toString()
      });
      patientToken = signAccessToken({
        sub: auditPatientUser._id.toString(),
        email: auditPatientUser.email,
        role: ROLES.PATIENT,
        profileId: auditPatient._id.toString()
      });
    });

    afterAll(async () => {
      await cleanupLogAuditFixtures();
    });

    describe('3.1 Payload, query string and error trace sanitization engine', () => {
      it('SENSITIVE_FIELDS and isSensitiveKey must cover credentials, personal data, and clinical data', () => {
        const requiredPatterns = [
          'password',
          'contraseña',
          'token',
          'secret',
          'authorization',
          'cookie',
          'dni',
          'telefono',
          'direccion',
          'fechanacimiento',
          'motivo',
          'soap',
          'vitals',
          'historial',
          'subjetivo',
          'objetivo',
          'apreciacion',
          'plan',
          'presion',
          'peso',
          'temperatura',
          'titulo',
          'diagnostico'
        ];

        requiredPatterns.forEach((pattern) => {
          expect(SENSITIVE_FIELDS).toContain(pattern);
        });

        expect(isSensitiveKey('password')).toBe(true);
        expect(isSensitiveKey('refreshToken')).toBe(true);
        expect(isSensitiveKey('motivoConsulta')).toBe(true);
        expect(isSensitiveKey('presionSistolica')).toBe(true);
        expect(isSensitiveKey('fechaNacimiento')).toBe(true);
        expect(isSensitiveKey('fechaDiagnostico')).toBe(true);
        expect(isSensitiveKey('specialty')).toBe(false);
        expect(isSensitiveKey('office')).toBe(false);
        expect(isSensitiveKey(null)).toBe(false);
      });

      it('sanitizeData must recursively redact nested objects and arrays without mutating the original payload', () => {
        const visitDate = new Date('2026-11-09T12:00:00.000Z');
        const originalPayload = {
          email: 'user@clinic.com',
          password: SECRET_PASSWORD,
          dni: LOG_AUDIT_DNI,
          phone: SECRET_PHONE,
          address: SECRET_ADDRESS,
          birthDate: SECRET_BIRTHDATE,
          reasonForVisit: SECRET_REASON,
          date: visitDate,
          metadata: {
            refreshToken: 'jwt.refresh.secret',
            nestedVitals: {
              systolicBP: 125,
              diastolicBP: 82,
              weight: 71.4,
              temperature: 36.7
            },
            nestedSoap: {
              subjective: SECRET_SUBJECTIVE,
              objective: SECRET_OBJECTIVE,
              assessment: SECRET_ASSESSMENT,
              plan: SECRET_PLAN
            }
          },
          items: [
            { title: SECRET_DIAGNOSIS, category: PROBLEM_CATEGORIES.CHRONIC },
            'primitive_item'
          ]
        };

        const sanitized = sanitizeData(originalPayload);

        // Original object must not be mutated
        expect(originalPayload.password).toBe(SECRET_PASSWORD);
        expect(originalPayload.reasonForVisit).toBe(SECRET_REASON);
        expect(originalPayload.metadata.nestedSoap.subjective).toBe(SECRET_SUBJECTIVE);

        // Direct and nested sensitive fields must be masked
        expect(sanitized.email).toBe('user@clinic.com');
        expect(sanitized.date).toBe(visitDate.toISOString());
        expect(sanitized.password).toBe(REDACTED_VALUE);
        expect(sanitized.dni).toBe(REDACTED_VALUE);
        expect(sanitized.phone).toBe(REDACTED_VALUE);
        expect(sanitized.address).toBe(REDACTED_VALUE);
        expect(sanitized.birthDate).toBe(REDACTED_VALUE);
        expect(sanitized.reasonForVisit).toBe(REDACTED_VALUE);
        expect(sanitized.metadata.refreshToken).toBe(REDACTED_VALUE);
        expect(sanitized.metadata.nestedVitals).toBe(REDACTED_VALUE);
        expect(sanitized.metadata.nestedSoap).toBe(REDACTED_VALUE);
        expect(sanitized.items[0].title).toBe(REDACTED_VALUE);
        expect(sanitized.items[0].category).toBe(PROBLEM_CATEGORIES.CHRONIC);
        expect(sanitized.items[1]).toBe('primitive_item');

        // Non-object values must be returned unchanged
        expect(sanitizeData(null)).toBeNull();
        expect(sanitizeData(undefined)).toBeUndefined();
        expect(sanitizeData('text')).toBe('text');
      });

      it('sanitizeUrl must anonymize sensitive query string parameters while preserving routes and operational filters', () => {
        expect(sanitizeUrl(`/api/v1/patients?dni=${LOG_AUDIT_DNI}&search=Elena&page=1`)).toBe(
          `/api/v1/patients?dni=${REDACTED_VALUE}&search=Elena&page=1`
        );

        expect(sanitizeUrl('/api/v1/auth/refresh?token=secreto123&motivoConsulta=dolor')).toBe(
          `/api/v1/auth/refresh?token=${REDACTED_VALUE}&motivoConsulta=${REDACTED_VALUE}`
        );

        // Edge cases for URLs without query, empty, or malformed sequences
        expect(sanitizeUrl('/api/v1/health')).toBe('/api/v1/health');
        expect(sanitizeUrl('/api/v1/patients?')).toBe('/api/v1/patients?');
        expect(sanitizeUrl('/api/v1/patients?dni')).toBe(`/api/v1/patients?dni=${REDACTED_VALUE}`);
        expect(sanitizeUrl('/api/v1/patients?dni%E0%A4%A=12345678')).toBe(
          `/api/v1/patients?dni%E0%A4%A=${REDACTED_VALUE}`
        );
        expect(sanitizeUrl('')).toBe('');
        expect(sanitizeUrl(null)).toBeNull();
      });

      it('sanitizeLogText, errorHandler and notFoundHandler must redact sensitive data in traces and 404 routes', () => {
        const rawErrorText = `E11000 duplicate key error collection: patients index: dni_1 dup key: { dni: "${LOG_AUDIT_DNI}", password: '${SECRET_PASSWORD}', reasonForVisit=${SECRET_REASON} }`;
        const sanitizedText = sanitizeLogText(rawErrorText);

        expect(sanitizedText).toContain(REDACTED_VALUE);
        expect(sanitizedText).not.toContain(LOG_AUDIT_DNI);
        expect(sanitizedText).not.toContain(SECRET_PASSWORD);
        expect(sanitizedText).not.toContain(SECRET_REASON);
        expect(sanitizeLogText(null)).toBeNull();

        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        try {
          const dbError = new Error(rawErrorText);
          const res = {
            status: jest.fn().mockReturnThis(),
            json: jest.fn().mockReturnThis()
          };
          errorHandler(dbError, {}, res, () => {});

          const loggedError = errorSpy.mock.calls.map((args) => args.join(' ')).join('\n');
          expect(loggedError).toContain(REDACTED_VALUE);
          expect(loggedError).not.toContain(LOG_AUDIT_DNI);
          expect(loggedError).not.toContain(SECRET_PASSWORD);
          expect(loggedError).not.toContain(SECRET_REASON);
        } finally {
          errorSpy.mockRestore();
        }

        let captured404Error;
        notFoundHandler(
          {
            method: 'GET',
            originalUrl: `/api/v1/non-existent-route?dni=${LOG_AUDIT_DNI}&token=secret_tok`
          },
          {},
          (err) => {
            captured404Error = err;
          }
        );
        expect(captured404Error.statusCode).toBe(404);
        expect(captured404Error.message).toContain(`dni=${REDACTED_VALUE}`);
        expect(captured404Error.message).toContain(`token=${REDACTED_VALUE}`);
        expect(captured404Error.message).not.toContain(LOG_AUDIT_DNI);
        expect(captured404Error.message).not.toContain('secret_tok');
      });
    });

    describe('3.2 HTTP requestLogger audit across Auth, Registry and Clinical payloads', () => {
      it('successful requests (2xx) must never dump request body or sensitive data into console.log', async () => {
        if (!isDBConnected) return;
        const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

        try {
          const loginRes = await request(app)
            .post('/api/v1/auth/login')
            .send({ email: auditPatientUser.email, password: SECRET_PASSWORD });
          expect(loginRes.statusCode).toBe(200);

          const searchRes = await request(app)
            .get(`/api/v1/patients?dni=${LOG_AUDIT_DNI}`)
            .set('Authorization', `Bearer ${adminToken}`);
          expect(searchRes.statusCode).toBe(200);

          const encounterRes = await request(app)
            .post('/api/v1/encounters')
            .set('Authorization', `Bearer ${doctorToken}`)
            .send({
              patientId: auditPatient._id.toString(),
              reasonForVisit: SECRET_REASON
            });
          expect(encounterRes.statusCode).toBe(201);

          const encounterId = encounterRes.body.data._id;

          const vitalsRes = await request(app)
            .post(`/api/v1/encounters/${encounterId}/vitals`)
            .set('Authorization', `Bearer ${doctorToken}`)
            .send({
              systolicBP: 122,
              diastolicBP: 78,
              weight: 68.5,
              temperature: 36.6
            });
          expect(vitalsRes.statusCode).toBe(200);

          const soapRes = await request(app)
            .post(`/api/v1/encounters/${encounterId}/soap`)
            .set('Authorization', `Bearer ${doctorToken}`)
            .send({
              subjective: SECRET_SUBJECTIVE,
              objective: SECRET_OBJECTIVE,
              assessment: SECRET_ASSESSMENT,
              plan: SECRET_PLAN
            });
          expect(soapRes.statusCode).toBe(200);

          const historyRes = await request(app)
            .get('/api/v1/patients/me/medical-history')
            .set('Authorization', `Bearer ${patientToken}`);
          expect(historyRes.statusCode).toBe(200);

          const stdOutput = logSpy.mock.calls.map((args) => args.join(' ')).join('\n');
          expect(warnSpy).not.toHaveBeenCalled();
          expect(stdOutput).toContain('[HTTP]');
          expect(stdOutput).toContain(`/api/v1/patients?dni=${REDACTED_VALUE}`);
          expect(stdOutput).not.toContain('Payload:');
          expect(stdOutput).not.toContain(SECRET_PASSWORD);
          expect(stdOutput).not.toContain(LOG_AUDIT_DNI);
          expect(stdOutput).not.toContain(SECRET_REASON);
          expect(stdOutput).not.toContain(SECRET_SUBJECTIVE);
          expect(stdOutput).not.toContain(SECRET_OBJECTIVE);
          expect(stdOutput).not.toContain(SECRET_ASSESSMENT);
          expect(stdOutput).not.toContain(SECRET_PLAN);
        } finally {
          logSpy.mockRestore();
          warnSpy.mockRestore();
        }
      });

      it('failed requests (4xx) in Auth and Patients must anonymize passwords, tokens and personal data', async () => {
        if (!isDBConnected) return;
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

        try {
          const leakedRefreshToken = 'super_secret_refresh_token_do_not_log';

          await request(app)
            .post('/api/v1/auth/login')
            .send({ email: auditPatientUser.email, password: 'SecretWrongPassword99!' });

          await request(app).post('/api/v1/auth/register').send({
            email: auditPatientUser.email,
            password: SECRET_PASSWORD,
            dni: LOG_AUDIT_DNI,
            firstName: 'Elena',
            lastName: 'Privacy',
            birthDate: SECRET_BIRTHDATE,
            gender: 'F',
            phone: SECRET_PHONE,
            address: SECRET_ADDRESS
          });

          await request(app)
            .post('/api/v1/auth/refresh')
            .send({ refreshToken: leakedRefreshToken });

          await request(app)
            .get(`/api/v1/patients?dni=${LOG_AUDIT_DNI}`)
            .set('Authorization', `Bearer ${patientToken}`);

          const warnOutput = warnSpy.mock.calls.map((args) => args.join(' ')).join('\n');

          expect(warnOutput).toContain(REDACTED_VALUE);
          expect(warnOutput).toContain(`/api/v1/patients?dni=${REDACTED_VALUE}`);
          expect(warnOutput).not.toContain('SecretWrongPassword99!');
          expect(warnOutput).not.toContain(SECRET_PASSWORD);
          expect(warnOutput).not.toContain(leakedRefreshToken);
          expect(warnOutput).not.toContain(LOG_AUDIT_DNI);
          expect(warnOutput).not.toContain(SECRET_PHONE);
          expect(warnOutput).not.toContain(SECRET_ADDRESS);
          expect(warnOutput).not.toContain(SECRET_BIRTHDATE);
        } finally {
          warnSpy.mockRestore();
        }
      });

      it('failed requests (4xx) in Clinical must anonymize reasonForVisit, vitals, SOAP notes and diagnoses', async () => {
        if (!isDBConnected) return;
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

        try {
          const nonExistentId = new mongoose.Types.ObjectId().toString();

          await request(app)
            .post('/api/v1/encounters')
            .set('Authorization', `Bearer ${doctorToken}`)
            .send({
              patientId: nonExistentId,
              reasonForVisit: SECRET_REASON
            });

          await request(app)
            .post(`/api/v1/encounters/${nonExistentId}/vitals`)
            .set('Authorization', `Bearer ${doctorToken}`)
            .send({
              systolicBP: 147.5,
              diastolicBP: 88.5,
              weight: 79.3,
              temperature: 38.4
            });

          await request(app)
            .post(`/api/v1/encounters/${nonExistentId}/soap`)
            .set('Authorization', `Bearer ${doctorToken}`)
            .send({
              subjective: SECRET_SUBJECTIVE,
              objective: SECRET_OBJECTIVE,
              assessment: SECRET_ASSESSMENT,
              plan: SECRET_PLAN
            });

          await request(app)
            .post(`/api/v1/patients/${nonExistentId}/medical-problems`)
            .set('Authorization', `Bearer ${doctorToken}`)
            .send({
              title: SECRET_DIAGNOSIS,
              category: PROBLEM_CATEGORIES.CHRONIC,
              diagnosisDate: '2026-05-20'
            });

          const warnOutput = warnSpy.mock.calls.map((args) => args.join(' ')).join('\n');

          expect(warnOutput).toContain(REDACTED_VALUE);
          expect(warnOutput).not.toContain(SECRET_REASON);
          expect(warnOutput).not.toContain('147.5');
          expect(warnOutput).not.toContain('88.5');
          expect(warnOutput).not.toContain('79.3');
          expect(warnOutput).not.toContain('38.4');
          expect(warnOutput).not.toContain(SECRET_SUBJECTIVE);
          expect(warnOutput).not.toContain(SECRET_OBJECTIVE);
          expect(warnOutput).not.toContain(SECRET_ASSESSMENT);
          expect(warnOutput).not.toContain(SECRET_PLAN);
          expect(warnOutput).not.toContain(SECRET_DIAGNOSIS);
          expect(warnOutput).not.toContain('2026-05-20');
        } finally {
          warnSpy.mockRestore();
        }
      });
    });

    describe('3.3 Domain module log audit', () => {
      it('no controller or service in src/modules may log payloads or sensitive data directly to console', () => {
        const listJsFiles = (dir) => {
          const entries = fs.readdirSync(dir, { withFileTypes: true });
          return entries.flatMap((entry) => {
            const fullPath = path.join(dir, entry.name);
            return entry.isDirectory()
              ? listJsFiles(fullPath)
              : fullPath.endsWith('.js')
                ? [fullPath]
                : [];
          });
        };

        const domainFiles = listJsFiles(MODULES_DIR);
        const filesWithDirectConsoleCalls = domainFiles.filter((filePath) => {
          const content = fs.readFileSync(filePath, 'utf-8');
          return /\bconsole\.(log|warn|error|info|debug)\s*\(/.test(content);
        });

        expect(domainFiles.length).toBeGreaterThan(0);
        expect(filesWithDirectConsoleCalls).toEqual([]);
      });
    });
  });

  describe('4. Swagger Contract (/api/docs) Validation Against Controllers and Routes', () => {
    const SWAGGER_PATH = path.join(ROOT_DIR, 'src', 'docs', 'swagger.json');
    const swaggerSpec = JSON.parse(fs.readFileSync(SWAGGER_PATH, 'utf-8'));

    /**
     * Dynamically extracts all HTTP routes mounted on the main /api/v1 router
     */
    const extractExpressRoutes = (rootRouter) => {
      const routes = [];

      for (const layer of rootRouter.stack) {
        if (!layer.handle || !layer.handle.stack) continue;

        const prefixMatch = layer.regexp.toString().match(/\\\/([a-z0-9-]+)\\\//i);
        const prefix = prefixMatch ? `/${prefixMatch[1]}` : '';
        let routerRequiresAuth = false;

        for (const subLayer of layer.handle.stack) {
          if (!subLayer.route && subLayer.name === 'authenticate') {
            routerRequiresAuth = true;
            continue;
          }

          if (!subLayer.route) continue;
          // Ignore router.all(...) guards that block mutations with 403
          if (subLayer.route.methods._all) continue;

          const subPath = subLayer.route.path === '/' ? '' : subLayer.route.path;
          const openApiPath = `${prefix}${subPath}`.replace(/:([a-zA-Z0-9_]+)/g, '{$1}');
          const methods = Object.keys(subLayer.route.methods).filter(
            (m) => subLayer.route.methods[m]
          );
          const requiresAuth =
            routerRequiresAuth ||
            subLayer.route.stack.some((stackItem) => stackItem.name === 'authenticate');
          const validatorSchema = subLayer.route.stack.find(
            (stackItem) => stackItem.handle?.zodSchema
          )?.handle?.zodSchema;
          const finalHandler = subLayer.route.stack[subLayer.route.stack.length - 1].handle;

          for (const method of methods) {
            routes.push({
              method: method.toLowerCase(),
              path: openApiPath,
              requiresAuth,
              validatorSchema: validatorSchema || null,
              handler: finalHandler
            });
          }
        }
      }

      return routes;
    };

    const unwrapZodObjectKeys = (zodNode) => {
      if (!zodNode || !zodNode._def) return [];
      const def = zodNode._def;
      if (def.typeName === 'ZodObject') return Object.keys(def.shape());
      if (def.typeName === 'ZodEffects') return unwrapZodObjectKeys(def.schema);
      if (def.typeName === 'ZodUnion') return unwrapZodObjectKeys(def.options[0]);
      return [];
    };

    const resolveSwaggerSchemaProperties = (schemaNode) => {
      if (!schemaNode) return [];
      if (schemaNode.properties) return Object.keys(schemaNode.properties);
      if (schemaNode.$ref) {
        const schemaName = schemaNode.$ref.replace('#/components/schemas/', '');
        return Object.keys(swaggerSpec.components?.schemas?.[schemaName]?.properties || {});
      }
      return [];
    };

    const collectAllRefs = (node, refs = []) => {
      if (!node || typeof node !== 'object') return refs;
      if (typeof node.$ref === 'string') refs.push(node.$ref);
      for (const value of Object.values(node)) {
        collectAllRefs(value, refs);
      }
      return refs;
    };

    it('src/docs/swagger.json must be a complete OpenAPI 3.0 spec with all domain schemas and valid references', () => {
      expect(swaggerSpec.openapi).toBe('3.0.0');
      expect(swaggerSpec.info.title).toBe('Clínica Vitalis REST API');
      expect(swaggerSpec.info.version).toBe('1.0.0');
      expect(swaggerSpec.servers).toEqual(
        expect.arrayContaining([expect.objectContaining({ url: '/api/v1' })])
      );
      expect(swaggerSpec.components.securitySchemes.bearerAuth).toEqual({
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT'
      });

      const expectedDomainSchemas = [
        'ApiResponse',
        'ApiError',
        'User',
        'Patient',
        'Practitioner',
        'Schedule',
        'Appointment',
        'FormVitals',
        'FormSoap',
        'Encounter',
        'MedicalProblem'
      ];
      expectedDomainSchemas.forEach((schemaName) => {
        expect(swaggerSpec.components.schemas[schemaName]).toBeDefined();
      });

      const allRefs = collectAllRefs(swaggerSpec);
      expect(allRefs.length).toBeGreaterThan(0);
      allRefs.forEach((ref) => {
        expect(ref.startsWith('#/components/schemas/')).toBe(true);
        const schemaName = ref.replace('#/components/schemas/', '');
        expect(swaggerSpec.components.schemas[schemaName]).toBeDefined();
      });
    });

    it('the /api/docs endpoint must serve Swagger UI with the exact contract from swagger.json', async () => {
      const htmlRes = await request(app).get('/api/docs/');
      expect(htmlRes.statusCode).toBe(200);
      expect(htmlRes.text).toContain('swagger-ui');

      const initRes = await request(app).get('/api/docs/swagger-ui-init.js');
      expect(initRes.statusCode).toBe(200);
      expect(initRes.text).toContain(swaggerSpec.info.title);

      Object.keys(swaggerSpec.paths).forEach((documentedPath) => {
        expect(initRes.text).toContain(documentedPath);
      });
    });

    it('there must be an exact (100%) correspondence between mounted Express routes and swagger.json operations', () => {
      const expressRoutes = extractExpressRoutes(v1Routes);
      const expressOperations = expressRoutes
        .map((r) => `${r.method.toUpperCase()} ${r.path}`)
        .sort();

      const swaggerOperations = Object.entries(swaggerSpec.paths)
        .flatMap(([routePath, pathItem]) =>
          Object.keys(pathItem).map((method) => `${method.toUpperCase()} ${routePath}`)
        )
        .sort();

      expect(expressOperations.length).toBeGreaterThan(0);
      expect(expressOperations).toEqual(swaggerOperations);
    });

    it('100% of exported functions across all controllers (*.controller.js) must be mounted in Express and documented in Swagger', async () => {
      const expressRoutes = extractExpressRoutes(v1Routes);
      const mountedHandlers = new Set(expressRoutes.map((r) => r.handler));

      const findControllerFiles = (dir) => {
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        return entries.flatMap((entry) => {
          const fullPath = path.join(dir, entry.name);
          return entry.isDirectory()
            ? findControllerFiles(fullPath)
            : entry.name.endsWith('.controller.js')
              ? [fullPath]
              : [];
        });
      };

      const controllerFiles = findControllerFiles(MODULES_DIR);
      expect(controllerFiles.length).toBeGreaterThan(0);

      for (const controllerFile of controllerFiles) {
        const controllerModule = await import(controllerFile);
        const exportedHandlers = Object.entries(controllerModule).filter(
          ([, value]) => typeof value === 'function'
        );

        expect(exportedHandlers.length).toBeGreaterThan(0);

        for (const [handlerName, handlerFn] of exportedHandlers) {
          expect(mountedHandlers.has(handlerFn)).toBe(true);
          const matchingRoutes = expressRoutes.filter((r) => r.handler === handlerFn);
          matchingRoutes.forEach((route) => {
            expect(swaggerSpec.paths[route.path]?.[route.method]).toBeDefined();
          });
          expect(handlerName.length).toBeGreaterThan(0);
        }
      }
    });

    it('Bearer auth config and Zod schemas (body, query and params) must match 100% with every Swagger operation', () => {
      const expressRoutes = extractExpressRoutes(v1Routes);

      for (const route of expressRoutes) {
        const operation = swaggerSpec.paths[route.path]?.[route.method];
        expect(operation).toBeDefined();
        expect(operation.summary).toBeTruthy();
        expect(operation.tags?.length).toBeGreaterThan(0);
        expect(Object.keys(operation.responses || {}).length).toBeGreaterThan(0);

        // Validate JWT security match (authenticate middleware vs bearerAuth security)
        const hasSwaggerBearer =
          Array.isArray(operation.security) &&
          operation.security.some((sec) => Array.isArray(sec.bearerAuth));
        expect(hasSwaggerBearer).toBe(route.requiresAuth);

        if (route.requiresAuth) {
          expect(operation.responses['401']).toBeDefined();
        }

        // Validate exact match of input fields between Zod and Swagger
        if (route.validatorSchema) {
          const shape = route.validatorSchema._def.shape();
          const zodBodyKeys = unwrapZodObjectKeys(shape.body).sort();
          const zodQueryKeys = unwrapZodObjectKeys(shape.query).sort();
          const zodParamKeys = unwrapZodObjectKeys(shape.params).sort();

          const swaggerBodySchema = operation.requestBody?.content?.['application/json']?.schema;
          const swaggerBodyKeys = resolveSwaggerSchemaProperties(swaggerBodySchema).sort();
          const swaggerQueryKeys = (operation.parameters || [])
            .filter((param) => param.in === 'query')
            .map((param) => param.name)
            .sort();
          const swaggerParamKeys = (operation.parameters || [])
            .filter((param) => param.in === 'path')
            .map((param) => param.name)
            .sort();

          expect(swaggerBodyKeys).toEqual(zodBodyKeys);
          expect(swaggerQueryKeys).toEqual(zodQueryKeys);
          expect(swaggerParamKeys).toEqual(zodParamKeys);
        }
      }
    });
  });

  describe('5. Server Stability and Graceful Shutdown on SIGINT and SIGTERM', () => {
    const SERVER_ENTRY = path.join(ROOT_DIR, 'src', 'server.js');

    const runServerAndSendSignal = (signal) =>
      new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [SERVER_ENTRY], {
          cwd: ROOT_DIR,
          env: {
            ...process.env,
            NODE_ENV: 'test',
            PORT: '0',
            MONGODB_URI: config.mongodbUri
          },
          stdio: ['ignore', 'pipe', 'pipe']
        });

        let stdout = '';
        let stderr = '';
        let signalSent = false;

        const timeout = setTimeout(() => {
          child.kill('SIGKILL');
          reject(
            new Error(
              `Timeout waiting for graceful shutdown on ${signal}. Output:\n${stdout}\n${stderr}`
            )
          );
        }, 9000);

        child.stdout.on('data', (chunk) => {
          stdout += chunk.toString();
          if (!signalSent && stdout.includes('Clinica Vitalis API started successfully')) {
            signalSent = true;
            child.kill(signal);
          }
        });

        child.stderr.on('data', (chunk) => {
          stderr += chunk.toString();
        });

        child.on('error', (err) => {
          clearTimeout(timeout);
          reject(err);
        });

        child.on('close', (code) => {
          clearTimeout(timeout);
          resolve({ code, stdout, stderr });
        });
      });

    it('createShutdownHandler must execute ordered and idempotent shutdown upon concurrent signals', async () => {
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      try {
        const closeDB = jest.fn().mockResolvedValue(undefined);
        const exit = jest.fn();
        const closeIdleConnections = jest.fn();
        const server = {
          closeIdleConnections,
          close: jest.fn((cb) => setTimeout(() => cb(null), 10))
        };

        const shutdown = createShutdownHandler({ server, closeDB, exit });

        // Fire SIGINT and SIGTERM concurrently to validate idempotency
        await Promise.all([shutdown('SIGINT'), shutdown('SIGTERM')]);

        expect(closeIdleConnections).toHaveBeenCalledTimes(1);
        expect(server.close).toHaveBeenCalledTimes(1);
        expect(closeDB).toHaveBeenCalledTimes(1);
        expect(exit).toHaveBeenCalledTimes(1);
        expect(exit).toHaveBeenCalledWith(0);
      } finally {
        logSpy.mockRestore();
      }
    });

    it('createShutdownHandler must stop pending DB reconnect attempts before closing MongoDB connection', async () => {
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      try {
        const order = [];
        const closeDB = jest.fn(async () => {
          order.push('closeDB');
        });
        const stopDBRetry = jest.fn(
          () =>
            new Promise((resolve) =>
              setTimeout(() => {
                order.push('stopDBRetry');
                resolve();
              }, 10)
            )
        );
        const exit = jest.fn(() => order.push('exit'));
        const server = {
          closeIdleConnections: jest.fn(() => order.push('closeIdleConnections')),
          close: jest.fn((cb) => {
            order.push('server.close');
            cb(null);
          })
        };

        const shutdown = createShutdownHandler({ server, closeDB, stopDBRetry, exit });
        await shutdown('SIGTERM');

        expect(stopDBRetry).toHaveBeenCalledTimes(1);
        expect(closeDB).toHaveBeenCalledTimes(1);
        expect(order).toEqual([
          'closeIdleConnections',
          'server.close',
          'stopDBRetry',
          'closeDB',
          'exit'
        ]);
      } finally {
        logSpy.mockRestore();
      }
    });

    it('createShutdownHandler must catch shutdown failures and exit with code 1', async () => {
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const closeDB = jest.fn().mockResolvedValue(undefined);
        const exit = jest.fn();
        const failingServer = {
          close: jest.fn((cb) => cb(new Error('HTTP socket closing failure')))
        };

        const shutdown = createShutdownHandler({ server: failingServer, closeDB, exit });
        await shutdown('SIGTERM');

        expect(exit).toHaveBeenCalledWith(1);
        const errorLogs = errorSpy.mock.calls.map((args) => args.join(' ')).join('\n');
        expect(errorLogs).toContain(
          '[Server Error] Error during graceful shutdown: HTTP socket closing failure'
        );
      } finally {
        logSpy.mockRestore();
        errorSpy.mockRestore();
      }
    });

    it('startServer must start the HTTP listener and register SIGINT and SIGTERM handlers', async () => {
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      const beforeSigIntCount = process.listenerCount('SIGINT');
      const beforeSigTermCount = process.listenerCount('SIGTERM');

      let started;
      try {
        started = await startServer({ port: 0, registerSignalHandlers: true });

        expect(started.server.listening).toBe(true);
        expect(process.listenerCount('SIGINT')).toBe(beforeSigIntCount + 1);
        expect(process.listenerCount('SIGTERM')).toBe(beforeSigTermCount + 1);

        started.removeSignalHandlers();
        expect(process.listenerCount('SIGINT')).toBe(beforeSigIntCount);
        expect(process.listenerCount('SIGTERM')).toBe(beforeSigTermCount);
      } finally {
        if (started?.server?.listening) {
          await new Promise((resolve) => started.server.close(resolve));
        }
        // Ensure Mongoose connection remains active for remaining tests
        if (isDBConnected && mongoose.connection.readyState !== 1) {
          await connectDB();
        }
        logSpy.mockRestore();
      }
    });

    it('getDBStatus, disconnectDB and connectDB must reflect state transitions and reconnect cleanly', async () => {
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

      try {
        if (!isDBConnected) {
          expect(getDBStatus()).toBe('disconnected');
          return;
        }

        expect(getDBStatus()).toBe('connected');

        // Emit connection pool lifecycle events to verify observability
        mongoose.connection.emit('reconnected');
        mongoose.connection.emit('error', new Error('Simulated network micro-outage'));

        const logOutput = logSpy.mock.calls.map((args) => args.join(' ')).join('\n');
        const errOutput = errorSpy.mock.calls.map((args) => args.join(' ')).join('\n');
        expect(logOutput).toContain('[Database] MongoDB reconnected successfully');
        expect(errOutput).toContain(
          '[Database Error] MongoDB connection error: Simulated network micro-outage'
        );

        await disconnectDB();
        expect(getDBStatus()).toBe('disconnected');

        // A second disconnectDB call with readyState === 0 must be a safe no-op
        await expect(disconnectDB()).resolves.toBeUndefined();

        const reconnected = await connectDB();
        expect(reconnected).toBeTruthy();
        expect(getDBStatus()).toBe('connected');
      } finally {
        if (isDBConnected && mongoose.connection.readyState !== 1) {
          await connectDB();
        }
        logSpy.mockRestore();
        warnSpy.mockRestore();
        errorSpy.mockRestore();
      }
    });

    it('actual src/server.js process must disconnect gracefully and exit with code 0 upon receiving SIGINT', async () => {
      const result = await runServerAndSendSignal('SIGINT');

      expect(result.code).toBe(0);
      expect(result.stdout).toContain('Clinica Vitalis API started successfully');
      expect(result.stdout).toContain(
        '[Server] Signal received (SIGINT). Gracefully shutting down server...'
      );
      if (isDBConnected) {
        expect(result.stdout).toContain('[Database] MongoDB connection closed');
      }
      expect(result.stdout).toContain('[Server] Connections closed. Process terminated.');
    });

    it('actual src/server.js process must disconnect gracefully and exit with code 0 upon receiving SIGTERM', async () => {
      const result = await runServerAndSendSignal('SIGTERM');

      expect(result.code).toBe(0);
      expect(result.stdout).toContain('Clinica Vitalis API started successfully');
      expect(result.stdout).toContain(
        '[Server] Signal received (SIGTERM). Gracefully shutting down server...'
      );
      if (isDBConnected) {
        expect(result.stdout).toContain('[Database] MongoDB connection closed');
      }
      expect(result.stdout).toContain('[Server] Connections closed. Process terminated.');
    });
  });
});
