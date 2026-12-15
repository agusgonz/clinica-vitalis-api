import { jest } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import request from 'supertest';
import app from '../src/app.js';
import { connectDB, disconnectDB } from '../src/config/db.js';
import { User } from '../src/modules/auth/user.model.js';
import { Patient } from '../src/modules/patients/patient.model.js';
import { Practitioner } from '../src/modules/practitioners/practitioner.model.js';
import { Appointment } from '../src/modules/appointments/appointment.model.js';
import { Encounter } from '../src/modules/clinical/encounter.model.js';
import { MedicalProblem } from '../src/modules/clinical/medicalProblem.model.js';
import {
  createEncounter,
  addVitalsToEncounter,
  addSoapToEncounter,
  createMedicalProblem
} from '../src/modules/clinical/encounter.service.js';
import { PROBLEM_CATEGORIES } from '../src/constants/problemCategories.js';
import { APPOINTMENT_STATUS } from '../src/constants/appointmentStatus.js';
import { ROLES } from '../src/constants/roles.js';
import { signAccessToken } from '../src/utils/jwt.js';

describe('Test Suite: Electronic Health Record, SOAP & Patient Portal', () => {
  let isDBConnected = false;
  const mockPatientId = new mongoose.Types.ObjectId();
  const mockDoctorId = new mongoose.Types.ObjectId();
  const mockAppointmentId = new mongoose.Types.ObjectId();

  let testPatient = { _id: mockPatientId, dni: '88776655' };
  let testDoctor = { _id: mockDoctorId, licenseNumber: 'MN-CLINICA-8001' };
  let testAppointment = { _id: mockAppointmentId };
  let practitionerToken = signAccessToken({
    sub: 'practitioner_123',
    email: 'dr.house@vitalis-clinical-test.com',
    role: ROLES.PRACTITIONER,
    profileId: mockDoctorId.toString()
  });
  let patientToken = signAccessToken({
    sub: 'patient_123',
    email: 'roberto.sanchez@vitalis-clinical-test.com',
    role: ROLES.PATIENT,
    profileId: mockPatientId.toString()
  });
  let adminToken = signAccessToken({
    sub: 'admin_123',
    email: 'admin@vitalis-clinical-test.com',
    role: ROLES.ADMIN
  });

  beforeAll(async () => {
    const conn = await connectDB();
    if (conn) {
      isDBConnected = true;

      await Encounter.syncIndexes();
      await MedicalProblem.syncIndexes();

      // Preventive cleanup of test data
      await User.deleteMany({ email: /.*@vitalis-clinical-test\.com/ });
      await Patient.deleteMany({ dni: '88776655' });
      await Practitioner.deleteMany({ licenseNumber: 'MN-CLINICA-8001' });

      // Create test patient
      testPatient = await Patient.create({
        dni: '88776655',
        firstName: 'Roberto',
        lastName: 'Sánchez',
        birthDate: new Date('1985-03-20'),
        gender: 'M',
        phone: '2614445566',
        address: '450 Colon Ave'
      });

      // Create test practitioner user and profile
      const doctorUser = await User.create({
        email: 'dr.house@vitalis-clinical-test.com',
        password: 'Password123!',
        role: ROLES.PRACTITIONER
      });

      testDoctor = await Practitioner.create({
        userId: doctorUser._id,
        licenseNumber: 'MN-CLINICA-8001',
        firstName: 'Gregory',
        lastName: 'House',
        specialties: ['Internal Medicine']
      });

      doctorUser.profileId = testDoctor._id;
      doctorUser.profileModel = 'Practitioner';
      await doctorUser.save();

      practitionerToken = signAccessToken({
        sub: doctorUser._id.toString(),
        email: doctorUser.email,
        role: ROLES.PRACTITIONER,
        profileId: testDoctor._id.toString()
      });

      patientToken = signAccessToken({
        sub: new mongoose.Types.ObjectId().toString(),
        email: 'roberto.sanchez@vitalis-clinical-test.com',
        role: ROLES.PATIENT,
        profileId: testPatient._id.toString()
      });

      adminToken = signAccessToken({
        sub: new mongoose.Types.ObjectId().toString(),
        email: 'admin@vitalis-clinical-test.com',
        role: ROLES.ADMIN
      });

      // Create associated test appointment
      testAppointment = await Appointment.create({
        patientId: testPatient._id,
        practitionerId: testDoctor._id,
        specialty: 'Internal Medicine',
        office: 'Office 202',
        date: new Date('2026-11-10T00:00:00.000Z'),
        startTime: '10:00',
        endTime: '10:30'
      });
    }
  });

  afterAll(async () => {
    if (isDBConnected) {
      await MedicalProblem.deleteMany({
        $or: [{ patientId: testPatient?._id }, { practitionerId: testDoctor?._id }]
      });
      await Encounter.deleteMany({
        $or: [{ patientId: testPatient?._id }, { practitionerId: testDoctor?._id }]
      });
      if (testAppointment) await Appointment.deleteMany({ _id: testAppointment._id });
      if (testPatient) await Patient.deleteMany({ _id: testPatient._id });
      if (testDoctor) await Practitioner.deleteMany({ _id: testDoctor._id });
      await User.deleteMany({ email: /.*@vitalis-clinical-test\.com/ });
      await disconnectDB();
    }
  });

  afterEach(async () => {
    if (isDBConnected && testPatient && testDoctor) {
      await MedicalProblem.deleteMany({
        $or: [{ patientId: testPatient._id }, { practitionerId: testDoctor._id }]
      });
      await Encounter.deleteMany({
        $or: [{ patientId: testPatient._id }, { practitionerId: testDoctor._id }]
      });
    }
  });

  describe('1. Encounter Model and Embedded FormVitals / FormSoap Subdocuments', () => {
    it('must create a valid clinical encounter with an associated appointment and default values', async () => {
      if (!isDBConnected) return;
      const encounter = await Encounter.create({
        appointmentId: testAppointment._id,
        patientId: testPatient._id,
        practitionerId: testDoctor._id,
        reasonForVisit: 'Annual checkup and tension headache'
      });

      expect(encounter._id).toBeDefined();
      expect(encounter.appointmentId.toString()).toBe(testAppointment._id.toString());
      expect(encounter.patientId.toString()).toBe(testPatient._id.toString());
      expect(encounter.practitionerId.toString()).toBe(testDoctor._id.toString());
      expect(encounter.reasonForVisit).toBe('Annual checkup and tension headache');
      expect(encounter.vitals).toBeNull();
      expect(encounter.soap).toBeNull();
      expect(encounter.date).toBeInstanceOf(Date);
      expect(encounter.createdAt).toBeInstanceOf(Date);
      expect(encounter.updatedAt).toBeInstanceOf(Date);
    });

    it('must allow creating a walk-in encounter without appointmentId', async () => {
      if (!isDBConnected) return;
      const encounter = await Encounter.create({
        patientId: testPatient._id,
        practitionerId: testDoctor._id,
        reasonForVisit: 'Urgent care visit for febrile illness'
      });

      expect(encounter._id).toBeDefined();
      expect(encounter.appointmentId).toBeNull();
      expect(encounter.reasonForVisit).toBe('Urgent care visit for febrile illness');
    });

    it('must atomically persist embedded vitals (FormVitals) and soap (FormSoap) subdocuments without their own _id', async () => {
      if (!isDBConnected) return;
      const encounter = await Encounter.create({
        appointmentId: testAppointment._id,
        patientId: testPatient._id,
        practitionerId: testDoctor._id,
        reasonForVisit: 'Complete clinical checkup',
        vitals: {
          systolicBP: 120,
          diastolicBP: 80,
          weight: 75.5,
          temperature: 36.6
        },
        soap: {
          subjective: 'Patient reports occasional headaches in the afternoon.',
          objective: 'Patient alert, normotensive, normal cardiopulmonary auscultation.',
          assessment: 'Mild tension headache with no focal neurological signs.',
          plan: 'Acetaminophen 500mg as needed, hydration and follow-up in 15 days.'
        }
      });

      const found = await Encounter.findById(encounter._id).lean();

      expect(found.vitals).toBeDefined();
      expect(found.vitals._id).toBeUndefined();
      expect(found.vitals.systolicBP).toBe(120);
      expect(found.vitals.diastolicBP).toBe(80);
      expect(found.vitals.weight).toBe(75.5);
      expect(found.vitals.temperature).toBe(36.6);

      expect(found.soap).toBeDefined();
      expect(found.soap._id).toBeUndefined();
      expect(found.soap.subjective).toContain('occasional headaches');
      expect(found.soap.objective).toContain('normotensive');
      expect(found.soap.assessment).toContain('tension headache');
      expect(found.soap.plan).toContain('Acetaminophen 500mg');
    });

    it('must reject an encounter when required fields are missing (patientId, practitionerId, reasonForVisit)', async () => {
      const invalidEncounter = new Encounter({});

      let validationError;
      try {
        await invalidEncounter.validate();
      } catch (err) {
        validationError = err;
      }

      expect(validationError).toBeDefined();
      expect(validationError.errors.patientId).toBeDefined();
      expect(validationError.errors.practitionerId).toBeDefined();
      expect(validationError.errors.reasonForVisit).toBeDefined();
    });

    it('must validate physiological ranges on the FormVitals subdocument at schema level', async () => {
      if (!isDBConnected) return;
      const invalidVitalsEncounter = new Encounter({
        patientId: testPatient._id,
        practitionerId: testDoctor._id,
        reasonForVisit: 'Out-of-range vital signs test',
        vitals: {
          systolicBP: 350,
          diastolicBP: 10,
          weight: -5,
          temperature: 50
        }
      });

      let validationError;
      try {
        await invalidVitalsEncounter.validate();
      } catch (err) {
        validationError = err;
      }

      expect(validationError).toBeDefined();
      expect(validationError.errors['vitals.systolicBP']).toBeDefined();
      expect(validationError.errors['vitals.diastolicBP']).toBeDefined();
      expect(validationError.errors['vitals.weight']).toBeDefined();
      expect(validationError.errors['vitals.temperature']).toBeDefined();
    });

    it('must have optimized compound indexes on the encounters collection', async () => {
      if (!isDBConnected) return;
      const indexes = await Encounter.collection.indexes();

      const patientHistoryIndex = indexes.find(
        (idx) => idx.key.patientId === 1 && idx.key.date === -1
      );
      expect(patientHistoryIndex).toBeDefined();

      const doctorHistoryIndex = indexes.find(
        (idx) => idx.key.practitionerId === 1 && idx.key.date === -1
      );
      expect(doctorHistoryIndex).toBeDefined();

      const appointmentSparseIndex = indexes.find((idx) => idx.key.appointmentId === 1);
      expect(appointmentSparseIndex).toBeDefined();
      expect(appointmentSparseIndex.sparse).toBe(true);
    });
  });

  describe('2. MedicalProblem Model and Diagnosis Categorization', () => {
    it('must register a chronic diagnosis linked to a clinical encounter with default values', async () => {
      if (!isDBConnected) return;
      const encounter = await Encounter.create({
        appointmentId: testAppointment._id,
        patientId: testPatient._id,
        practitionerId: testDoctor._id,
        reasonForVisit: 'Blood pressure monitoring'
      });

      const problem = await MedicalProblem.create({
        patientId: testPatient._id,
        practitionerId: testDoctor._id,
        encounterId: encounter._id,
        title: 'Primary Arterial Hypertension',
        category: PROBLEM_CATEGORIES.CHRONIC
      });

      expect(problem._id).toBeDefined();
      expect(problem.patientId.toString()).toBe(testPatient._id.toString());
      expect(problem.practitionerId.toString()).toBe(testDoctor._id.toString());
      expect(problem.encounterId.toString()).toBe(encounter._id.toString());
      expect(problem.title).toBe('Primary Arterial Hypertension');
      expect(problem.category).toBe(PROBLEM_CATEGORIES.CHRONIC);
      expect(problem.isActive).toBe(true);
      expect(problem.diagnosisDate).toBeInstanceOf(Date);
      expect(problem.createdAt).toBeInstanceOf(Date);
      expect(problem.updatedAt).toBeInstanceOf(Date);
    });

    it('must allow registering acute diagnoses and medical history without an associated encounterId', async () => {
      if (!isDBConnected) return;
      const acuteProblem = await MedicalProblem.create({
        patientId: testPatient._id,
        practitionerId: testDoctor._id,
        title: 'Streptococcal pharyngotonsillitis',
        category: PROBLEM_CATEGORIES.ACUTE
      });

      const historyProblem = await MedicalProblem.create({
        patientId: testPatient._id,
        practitionerId: testDoctor._id,
        title: 'Appendectomy in 2015',
        category: PROBLEM_CATEGORIES.HISTORY,
        diagnosisDate: new Date('2015-06-10'),
        isActive: false
      });

      expect(acuteProblem.encounterId).toBeNull();
      expect(acuteProblem.category).toBe(PROBLEM_CATEGORIES.ACUTE);
      expect(acuteProblem.isActive).toBe(true);

      expect(historyProblem.encounterId).toBeNull();
      expect(historyProblem.category).toBe(PROBLEM_CATEGORIES.HISTORY);
      expect(historyProblem.isActive).toBe(false);
    });

    it('must reject a medical problem if required fields are missing (patientId, practitionerId, title, category)', async () => {
      const invalidProblem = new MedicalProblem({});

      let validationError;
      try {
        await invalidProblem.validate();
      } catch (err) {
        validationError = err;
      }

      expect(validationError).toBeDefined();
      expect(validationError.errors.patientId).toBeDefined();
      expect(validationError.errors.practitionerId).toBeDefined();
      expect(validationError.errors.title).toBeDefined();
      expect(validationError.errors.category).toBeDefined();
    });

    it('must reject a category not belonging to the [acute, chronic, history] enum', async () => {
      if (!isDBConnected) return;
      const invalidCategoryProblem = new MedicalProblem({
        patientId: testPatient._id,
        practitionerId: testDoctor._id,
        title: 'Diagnosis with invalid category',
        category: 'experimental'
      });

      let validationError;
      try {
        await invalidCategoryProblem.validate();
      } catch (err) {
        validationError = err;
      }

      expect(validationError).toBeDefined();
      expect(validationError.errors.category).toBeDefined();
      expect(validationError.errors.category.message).toContain('acute, chronic or history');
    });

    it('must have optimized compound indexes on the medicalproblems collection', async () => {
      if (!isDBConnected) return;
      const indexes = await MedicalProblem.collection.indexes();

      const patientActiveDateIndex = indexes.find(
        (idx) => idx.key.patientId === 1 && idx.key.isActive === 1 && idx.key.diagnosisDate === -1
      );
      expect(patientActiveDateIndex).toBeDefined();

      const patientCategoryIndex = indexes.find(
        (idx) => idx.key.patientId === 1 && idx.key.category === 1
      );
      expect(patientCategoryIndex).toBeDefined();

      const encounterSparseIndex = indexes.find((idx) => idx.key.encounterId === 1);
      expect(encounterSparseIndex).toBeDefined();
      expect(encounterSparseIndex.sparse).toBe(true);
    });
  });

  describe('3. POST /api/v1/encounters and GET /api/v1/encounters Endpoints', () => {
    it('POST /api/v1/encounters must reject unauthenticated requests with 401', async () => {
      const res = await request(app).post('/api/v1/encounters').send({
        patientId: testPatient._id.toString(),
        reasonForVisit: 'Unauthenticated attempt'
      });

      expect(res.status).toBe(401);
      expect(res.body.status).toBe('fail');
    });

    it('POST /api/v1/encounters must forbid access to users with patient or admin role (403 Forbidden)', async () => {
      const resPatient = await request(app)
        .post('/api/v1/encounters')
        .set('Authorization', `Bearer ${patientToken}`)
        .send({
          patientId: testPatient._id.toString(),
          reasonForVisit: 'Attempt with patient role'
        });

      const resAdmin = await request(app)
        .post('/api/v1/encounters')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          patientId: testPatient._id.toString(),
          reasonForVisit: 'Attempt with admin role'
        });

      expect(resPatient.status).toBe(403);
      expect(resAdmin.status).toBe(403);
    });

    it('POST /api/v1/encounters must validate required fields and ID formats with Zod (400 Bad Request)', async () => {
      const resInvalid = await request(app)
        .post('/api/v1/encounters')
        .set('Authorization', `Bearer ${practitionerToken}`)
        .send({
          patientId: 'invalid-id',
          reasonForVisit: 'ab'
        });

      expect(resInvalid.status).toBe(400);
      expect(resInvalid.body.status).toBe('fail');
    });

    it('POST /api/v1/encounters must create the encounter with practitioner role and update the associated appointment to attended (201)', async () => {
      if (!isDBConnected) return;
      const appointmentToAttend = await Appointment.create({
        patientId: testPatient._id,
        practitionerId: testDoctor._id,
        specialty: 'Internal Medicine',
        office: 'Office 202',
        date: new Date('2026-11-12T00:00:00.000Z'),
        startTime: '11:00',
        endTime: '11:30',
        status: APPOINTMENT_STATUS.BOOKED
      });

      const res = await request(app)
        .post('/api/v1/encounters')
        .set('Authorization', `Bearer ${practitionerToken}`)
        .send({
          appointmentId: appointmentToAttend._id.toString(),
          patientId: testPatient._id.toString(),
          reasonForVisit: 'Clinical follow-up for arterial hypertension'
        });

      expect(res.status).toBe(201);
      expect(res.body.status).toBe('success');
      expect(res.body.data.appointmentId).toBe(appointmentToAttend._id.toString());
      expect(res.body.data.patientId).toBe(testPatient._id.toString());
      expect(res.body.data.practitionerId).toBe(testDoctor._id.toString());
      expect(res.body.data.reasonForVisit).toBe('Clinical follow-up for arterial hypertension');

      // Verify the associated appointment status changed to 'attended'
      const updatedAppointment = await Appointment.findById(appointmentToAttend._id);
      expect(updatedAppointment.status).toBe(APPOINTMENT_STATUS.ATTENDED);

      await Appointment.deleteOne({ _id: appointmentToAttend._id });
    });

    it('POST /api/v1/encounters must respond 409 Conflict if the associated appointment is already attended', async () => {
      if (!isDBConnected) return;
      const attendedAppointment = await Appointment.create({
        patientId: testPatient._id,
        practitionerId: testDoctor._id,
        specialty: 'Internal Medicine',
        office: 'Office 202',
        date: new Date('2026-11-13T00:00:00.000Z'),
        startTime: '12:00',
        endTime: '12:30',
        status: APPOINTMENT_STATUS.ATTENDED
      });

      const res = await request(app)
        .post('/api/v1/encounters')
        .set('Authorization', `Bearer ${practitionerToken}`)
        .send({
          appointmentId: attendedAppointment._id.toString(),
          patientId: testPatient._id.toString(),
          reasonForVisit: 'Attempted duplicate encounter on same appointment'
        });

      expect(res.status).toBe(409);
      expect(res.body.status).toBe('fail');

      await Appointment.deleteOne({ _id: attendedAppointment._id });
    });

    it('POST /api/v1/encounters must respond 400 Bad Request if the associated appointment is cancelled', async () => {
      if (!isDBConnected) return;
      const cancelledAppointment = await Appointment.create({
        patientId: testPatient._id,
        practitionerId: testDoctor._id,
        specialty: 'Internal Medicine',
        office: 'Office 202',
        date: new Date('2026-11-14T00:00:00.000Z'),
        startTime: '09:00',
        endTime: '09:30',
        status: APPOINTMENT_STATUS.CANCELLED
      });

      const res = await request(app)
        .post('/api/v1/encounters')
        .set('Authorization', `Bearer ${practitionerToken}`)
        .send({
          appointmentId: cancelledAppointment._id.toString(),
          patientId: testPatient._id.toString(),
          reasonForVisit: 'Attempted care on cancelled appointment'
        });

      expect(res.status).toBe(400);
      expect(res.body.status).toBe('fail');

      await Appointment.deleteOne({ _id: cancelledAppointment._id });
    });

    it('POST /api/v1/encounters must allow walk-in care without appointmentId and GET /api/v1/encounters must list them', async () => {
      if (!isDBConnected) return;
      const createRes = await request(app)
        .post('/api/v1/encounters')
        .set('Authorization', `Bearer ${practitionerToken}`)
        .send({
          patientId: testPatient._id.toString(),
          reasonForVisit: 'Walk-in care for acute abdominal pain'
        });

      expect(createRes.status).toBe(201);
      expect(createRes.body.data.appointmentId).toBeNull();

      const listRes = await request(app)
        .get(`/api/v1/encounters?patientId=${testPatient._id.toString()}`)
        .set('Authorization', `Bearer ${practitionerToken}`);

      expect(listRes.status).toBe(200);
      expect(listRes.body.status).toBe('success');
      expect(Array.isArray(listRes.body.data)).toBe(true);
      expect(listRes.body.data.length).toBe(1);
      expect(listRes.body.data[0].reasonForVisit).toBe('Walk-in care for acute abdominal pain');
    });
  });

  describe('4. POST /api/v1/encounters/:id/vitals and POST /api/v1/encounters/:id/soap Endpoints', () => {
    it('must reject vitals and soap requests from patient or admin roles with 403 Forbidden', async () => {
      if (!isDBConnected) return;
      const encounter = await Encounter.create({
        patientId: testPatient._id,
        practitionerId: testDoctor._id,
        reasonForVisit: 'Clinical checkup'
      });

      const resVitalsPatient = await request(app)
        .post(`/api/v1/encounters/${encounter._id.toString()}/vitals`)
        .set('Authorization', `Bearer ${patientToken}`)
        .send({
          systolicBP: 120,
          diastolicBP: 80,
          weight: 70,
          temperature: 36.5
        });

      const resSoapAdmin = await request(app)
        .post(`/api/v1/encounters/${encounter._id.toString()}/soap`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          subjective: 'Patient statement',
          objective: 'Normal physical exam',
          assessment: 'Healthy patient',
          plan: 'Annual checkup'
        });

      expect(resVitalsPatient.status).toBe(403);
      expect(resSoapAdmin.status).toBe(403);
    });

    it('POST /api/v1/encounters/:id/vitals must reject out-of-range physiological values with 400 Bad Request', async () => {
      if (!isDBConnected) return;
      const encounter = await Encounter.create({
        patientId: testPatient._id,
        practitionerId: testDoctor._id,
        reasonForVisit: 'Vital signs check'
      });

      // Systolic BP > 300, diastolic BP < 20, weight < 0.5, temperature > 45
      const resOutOfRange = await request(app)
        .post(`/api/v1/encounters/${encounter._id.toString()}/vitals`)
        .set('Authorization', `Bearer ${practitionerToken}`)
        .send({
          systolicBP: 320,
          diastolicBP: 15,
          weight: 0.2,
          temperature: 46.5
        });

      expect(resOutOfRange.status).toBe(400);
      expect(resOutOfRange.body.status).toBe('fail');
    });

    it('POST /api/v1/encounters/:id/vitals must reject clinical incoherence when systolicBP <= diastolicBP (400)', async () => {
      if (!isDBConnected) return;
      const encounter = await Encounter.create({
        patientId: testPatient._id,
        practitionerId: testDoctor._id,
        reasonForVisit: 'Blood pressure monitoring'
      });

      const resIncoherent = await request(app)
        .post(`/api/v1/encounters/${encounter._id.toString()}/vitals`)
        .set('Authorization', `Bearer ${practitionerToken}`)
        .send({
          systolicBP: 90,
          diastolicBP: 100,
          weight: 72,
          temperature: 36.7
        });

      expect(resIncoherent.status).toBe(400);
      expect(resIncoherent.body.status).toBe('fail');
    });

    it('POST /api/v1/encounters/:id/vitals and /:id/soap must respond 404 if encounter does not exist', async () => {
      if (!isDBConnected) return;
      const nonExistentId = new mongoose.Types.ObjectId().toString();

      const resVitals404 = await request(app)
        .post(`/api/v1/encounters/${nonExistentId}/vitals`)
        .set('Authorization', `Bearer ${practitionerToken}`)
        .send({
          systolicBP: 120,
          diastolicBP: 80,
          weight: 70,
          temperature: 36.5
        });

      const resSoap404 = await request(app)
        .post(`/api/v1/encounters/${nonExistentId}/soap`)
        .set('Authorization', `Bearer ${practitionerToken}`)
        .send({
          subjective: 'Valid subjective report',
          objective: 'Valid objective findings',
          assessment: 'Valid diagnostic assessment',
          plan: 'Valid therapeutic plan'
        });

      expect(resVitals404.status).toBe(404);
      expect(resSoap404.status).toBe(404);
    });

    it('POST /api/v1/encounters/:id/soap must validate that all 4 components (S, O, A, P) are required (400)', async () => {
      if (!isDBConnected) return;
      const encounter = await Encounter.create({
        patientId: testPatient._id,
        practitionerId: testDoctor._id,
        reasonForVisit: 'Incomplete clinical progress note'
      });

      const resInvalidSoap = await request(app)
        .post(`/api/v1/encounters/${encounter._id.toString()}/soap`)
        .set('Authorization', `Bearer ${practitionerToken}`)
        .send({
          subjective: 'Patient with dry cough',
          objective: 'ab' // too short, plus assessment and plan are missing
        });

      expect(resInvalidSoap.status).toBe(400);
      expect(resInvalidSoap.body.status).toBe('fail');
    });

    it('must successfully record vitals and soap on a clinical encounter and persist them in MongoDB (200 OK)', async () => {
      if (!isDBConnected) return;
      const encounter = await Encounter.create({
        patientId: testPatient._id,
        practitionerId: testDoctor._id,
        reasonForVisit: 'Comprehensive consultation with vital signs and SOAP note'
      });

      const resVitals = await request(app)
        .post(`/api/v1/encounters/${encounter._id.toString()}/vitals`)
        .set('Authorization', `Bearer ${practitionerToken}`)
        .send({
          systolicBP: 125,
          diastolicBP: 82,
          weight: 78.4,
          temperature: 36.8
        });

      expect(resVitals.status).toBe(200);
      expect(resVitals.body.status).toBe('success');
      expect(resVitals.body.data.vitals).toEqual({
        systolicBP: 125,
        diastolicBP: 82,
        weight: 78.4,
        temperature: 36.8
      });

      const resSoap = await request(app)
        .post(`/api/v1/encounters/${encounter._id.toString()}/soap`)
        .set('Authorization', `Bearer ${practitionerToken}`)
        .send({
          subjective: 'Patient reports mild fatigue after moderate physical exertion.',
          objective: 'Normal heart sounds, clear vesicular breath sounds bilaterally.',
          assessment: 'Functional asthenia under evaluation, blood pressure within normal limits.',
          plan: 'Order full blood panel, thyroid profile and follow-up in 10 days.'
        });

      expect(resSoap.status).toBe(200);
      expect(resSoap.body.status).toBe('success');
      expect(resSoap.body.data.soap).toEqual({
        subjective: 'Patient reports mild fatigue after moderate physical exertion.',
        objective: 'Normal heart sounds, clear vesicular breath sounds bilaterally.',
        assessment: 'Functional asthenia under evaluation, blood pressure within normal limits.',
        plan: 'Order full blood panel, thyroid profile and follow-up in 10 days.'
      });
      // Verify previously recorded vital signs remain intact on the document
      expect(resSoap.body.data.vitals.systolicBP).toBe(125);
    });
  });

  describe('5. Diagnosis Management Endpoints POST and GET /api/v1/patients/:id/medical-problems', () => {
    it('POST /api/v1/patients/:id/medical-problems must reject requests with patient or admin role (403 Forbidden)', async () => {
      const resPatient = await request(app)
        .post(`/api/v1/patients/${testPatient._id.toString()}/medical-problems`)
        .set('Authorization', `Bearer ${patientToken}`)
        .send({
          title: 'Disallowed self-diagnosis',
          category: PROBLEM_CATEGORIES.ACUTE
        });

      const resAdmin = await request(app)
        .post(`/api/v1/patients/${testPatient._id.toString()}/medical-problems`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          title: 'Disallowed diagnosis by admin',
          category: PROBLEM_CATEGORIES.CHRONIC
        });

      expect(resPatient.status).toBe(403);
      expect(resAdmin.status).toBe(403);
    });

    it('POST /api/v1/patients/:id/medical-problems must validate title and category with Zod (400 Bad Request)', async () => {
      const resInvalid = await request(app)
        .post(`/api/v1/patients/${testPatient._id.toString()}/medical-problems`)
        .set('Authorization', `Bearer ${practitionerToken}`)
        .send({
          title: 'Hi',
          category: 'invalid'
        });

      expect(resInvalid.status).toBe(400);
      expect(resInvalid.body.status).toBe('fail');
    });

    it('POST /api/v1/patients/:id/medical-problems must respond 404 if patient or encounterId does not exist', async () => {
      if (!isDBConnected) return;
      const fakeId = new mongoose.Types.ObjectId().toString();

      const resNoPatient = await request(app)
        .post(`/api/v1/patients/${fakeId}/medical-problems`)
        .set('Authorization', `Bearer ${practitionerToken}`)
        .send({
          title: 'Type 2 Diabetes Mellitus',
          category: PROBLEM_CATEGORIES.CHRONIC
        });

      const resNoEncounter = await request(app)
        .post(`/api/v1/patients/${testPatient._id.toString()}/medical-problems`)
        .set('Authorization', `Bearer ${practitionerToken}`)
        .send({
          encounterId: fakeId,
          title: 'Type 2 Diabetes Mellitus',
          category: PROBLEM_CATEGORIES.CHRONIC
        });

      expect(resNoPatient.status).toBe(404);
      expect(resNoEncounter.status).toBe(404);
    });

    it('POST and GET /api/v1/patients/:id/medical-problems must allow practitioner to register and list categorized diagnoses', async () => {
      if (!isDBConnected) return;
      const encounter = await Encounter.create({
        patientId: testPatient._id,
        practitionerId: testDoctor._id,
        reasonForVisit: 'Metabolic evaluation'
      });

      const resChronic = await request(app)
        .post(`/api/v1/patients/${testPatient._id.toString()}/medical-problems`)
        .set('Authorization', `Bearer ${practitionerToken}`)
        .send({
          encounterId: encounter._id.toString(),
          title: 'Mixed Dyslipidemia',
          category: PROBLEM_CATEGORIES.CHRONIC
        });

      expect(resChronic.status).toBe(201);
      expect(resChronic.body.status).toBe('success');
      expect(resChronic.body.data.title).toBe('Mixed Dyslipidemia');
      expect(resChronic.body.data.category).toBe(PROBLEM_CATEGORIES.CHRONIC);
      expect(resChronic.body.data.encounterId).toBe(encounter._id.toString());

      const resAcute = await request(app)
        .post(`/api/v1/patients/${testPatient._id.toString()}/medical-problems`)
        .set('Authorization', `Bearer ${practitionerToken}`)
        .send({
          title: 'Acute viral bronchitis',
          category: PROBLEM_CATEGORIES.ACUTE
        });

      expect(resAcute.status).toBe(201);

      // Query full list and category-filtered list
      const resListAll = await request(app)
        .get(`/api/v1/patients/${testPatient._id.toString()}/medical-problems`)
        .set('Authorization', `Bearer ${practitionerToken}`);

      expect(resListAll.status).toBe(200);
      expect(resListAll.body.data.length).toBe(2);

      const resListChronic = await request(app)
        .get(
          `/api/v1/patients/${testPatient._id.toString()}/medical-problems?category=${PROBLEM_CATEGORIES.CHRONIC}`
        )
        .set('Authorization', `Bearer ${practitionerToken}`);

      expect(resListChronic.status).toBe(200);
      expect(resListChronic.body.data.length).toBe(1);
      expect(resListChronic.body.data[0].title).toBe('Mixed Dyslipidemia');
    });

    it('GET /api/v1/patients/:id/medical-problems must allow the patient to view own diagnoses and block access to other patients (Anti-IDOR)', async () => {
      if (!isDBConnected) return;
      await MedicalProblem.create({
        patientId: testPatient._id,
        practitionerId: testDoctor._id,
        title: 'Mild bronchial asthma',
        category: PROBLEM_CATEGORIES.CHRONIC
      });

      const resOwn = await request(app)
        .get(`/api/v1/patients/${testPatient._id.toString()}/medical-problems`)
        .set('Authorization', `Bearer ${patientToken}`);

      expect(resOwn.status).toBe(200);
      expect(resOwn.body.data.length).toBe(1);
      expect(resOwn.body.data[0].title).toBe('Mild bronchial asthma');

      const otherPatientId = new mongoose.Types.ObjectId().toString();
      const resIdor = await request(app)
        .get(`/api/v1/patients/${otherPatientId}/medical-problems`)
        .set('Authorization', `Bearer ${patientToken}`);

      expect(resIdor.status).toBe(403);
      expect(resIdor.body.status).toBe('fail');
    });
  });

  describe('6. Read-Only Endpoint GET /api/v1/patients/me/medical-history', () => {
    it('must reject unauthenticated requests (401) or admin and practitioner roles (403)', async () => {
      const resUnauth = await request(app).get('/api/v1/patients/me/medical-history');

      const resAdmin = await request(app)
        .get('/api/v1/patients/me/medical-history')
        .set('Authorization', `Bearer ${adminToken}`);

      const resProf = await request(app)
        .get('/api/v1/patients/me/medical-history')
        .set('Authorization', `Bearer ${practitionerToken}`);

      expect(resUnauth.status).toBe(401);
      expect(resAdmin.status).toBe(403);
      expect(resProf.status).toBe(403);
    });

    it('must return exclusively the logged-in patient encounters, diagnoses and prescriptions with strict isolation (Anti-IDOR)', async () => {
      if (!isDBConnected) return;
      // Create a second patient with separate medical history to verify isolation
      const otherPatient = await Patient.create({
        dni: '77665544',
        firstName: 'Elena',
        lastName: 'Gutiérrez',
        birthDate: new Date('1992-07-12'),
        gender: 'F',
        phone: '2619998877',
        address: '900 Las Heras St'
      });

      try {
        // Patient 1 (testPatient) medical history
        await Encounter.create({
          appointmentId: testAppointment._id,
          patientId: testPatient._id,
          practitionerId: testDoctor._id,
          reasonForVisit: 'Annual cardiology checkup',
          vitals: {
            systolicBP: 118,
            diastolicBP: 76,
            weight: 74,
            temperature: 36.5
          },
          soap: {
            subjective: 'Patient asymptomatic on home blood pressure checks.',
            objective: 'Cardiovascular examination within normal limits.',
            assessment: 'Controlled arterial hypertension.',
            plan: 'Prescription: Losartan 50mg 1 tablet every 24 hours for 30 days.'
          }
        });

        await MedicalProblem.create({
          patientId: testPatient._id,
          practitionerId: testDoctor._id,
          title: 'Essential Arterial Hypertension',
          category: PROBLEM_CATEGORIES.CHRONIC
        });

        // Patient 2 (otherPatient) confidential medical history
        await Encounter.create({
          patientId: otherPatient._id,
          practitionerId: testDoctor._id,
          reasonForVisit: 'Confidential visit of another patient',
          soap: {
            subjective: 'Elena private data',
            objective: 'Elena physical exam',
            assessment: 'Elena private diagnosis',
            plan: 'Prescription: Levothyroxine 75mcg on an empty stomach.'
          }
        });

        await MedicalProblem.create({
          patientId: otherPatient._id,
          practitionerId: testDoctor._id,
          title: 'Primary Hypothyroidism',
          category: PROBLEM_CATEGORIES.CHRONIC
        });

        // Patient 1 queries their own medical history
        const res = await request(app)
          .get('/api/v1/patients/me/medical-history')
          .set('Authorization', `Bearer ${patientToken}`);

        expect(res.status).toBe(200);
        expect(res.body.status).toBe('success');
        expect(res.body.data.patient._id).toBe(testPatient._id.toString());
        expect(res.body.data.patient.dni).toBe('88776655');

        // Must contain only Patient 1's encounter
        expect(res.body.data.encounters.length).toBe(1);
        expect(res.body.data.encounters[0].reasonForVisit).toBe('Annual cardiology checkup');
        expect(res.body.data.encounters[0].vitals.systolicBP).toBe(118);

        // Must contain only Patient 1's diagnosis
        expect(res.body.data.medicalProblems.length).toBe(1);
        expect(res.body.data.medicalProblems[0].title).toBe('Essential Arterial Hypertension');

        // Must contain the prescription extracted from Patient 1's SOAP plan and none from Patient 2
        expect(res.body.data.prescriptions.length).toBe(1);
        expect(res.body.data.prescriptions[0].planInstructions).toContain('Losartan 50mg');
      } finally {
        await Encounter.deleteMany({ patientId: otherPatient._id });
        await MedicalProblem.deleteMany({ patientId: otherPatient._id });
        await Patient.deleteOne({ _id: otherPatient._id });
      }
    });
  });

  describe('7. Strict Prohibition of Clinical Mutations by Patient and Admin', () => {
    it('must forbid with 403 Forbidden any mutation attempt (POST, PUT, PATCH, DELETE) on /api/v1/patients/me/medical-history', async () => {
      const methods = ['post', 'put', 'patch', 'delete'];

      for (const method of methods) {
        const resPatient = await request(app)
          [method]('/api/v1/patients/me/medical-history')
          .set('Authorization', `Bearer ${patientToken}`)
          .send({ reasonForVisit: 'Attempted EHR tampering' });

        const resAdmin = await request(app)
          [method]('/api/v1/patients/me/medical-history')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ reasonForVisit: 'Attempted admin tampering' });

        expect(resPatient.status).toBe(403);
        expect(resPatient.body.status).toBe('fail');
        expect(resAdmin.status).toBe(403);
        expect(resAdmin.body.status).toBe('fail');
      }
    });

    it('must forbid with 403 Forbidden any mutation verb (POST, PUT, PATCH, DELETE) on encounter and medical problem routes for patient and admin', async () => {
      if (!isDBConnected) return;
      const encounter = await Encounter.create({
        patientId: testPatient._id,
        practitionerId: testDoctor._id,
        reasonForVisit: 'Immutable encounter for non-medical roles'
      });

      const targetPaths = [
        '/api/v1/encounters',
        `/api/v1/encounters/${encounter._id.toString()}`,
        `/api/v1/encounters/${encounter._id.toString()}/vitals`,
        `/api/v1/encounters/${encounter._id.toString()}/soap`,
        `/api/v1/patients/${testPatient._id.toString()}/medical-problems`
      ];

      const methods = ['post', 'put', 'patch', 'delete'];

      for (const targetPath of targetPaths) {
        for (const method of methods) {
          const resPatient = await request(app)
            [method](targetPath)
            .set('Authorization', `Bearer ${patientToken}`)
            .send({});

          const resAdmin = await request(app)
            [method](targetPath)
            .set('Authorization', `Bearer ${adminToken}`)
            .send({});

          expect(resPatient.status).toBe(403);
          expect(resAdmin.status).toBe(403);
        }
      }
    });

    it('the clinical service layer must reject direct mutation calls from patient or admin roles with 403 (Defense in Depth)', async () => {
      if (!isDBConnected) return;
      const encounter = await Encounter.create({
        patientId: testPatient._id,
        practitionerId: testDoctor._id,
        reasonForVisit: 'Service layer defense test'
      });

      const fakePatientUser = { id: new mongoose.Types.ObjectId().toString(), role: ROLES.PATIENT };
      const fakeAdminUser = { id: new mongoose.Types.ObjectId().toString(), role: ROLES.ADMIN };

      await expect(
        createEncounter(
          { patientId: testPatient._id.toString(), reasonForVisit: 'Direct attempt' },
          fakePatientUser
        )
      ).rejects.toMatchObject({ statusCode: 403 });

      await expect(
        addVitalsToEncounter(
          encounter._id.toString(),
          { systolicBP: 120, diastolicBP: 80, weight: 70, temperature: 36.5 },
          fakeAdminUser
        )
      ).rejects.toMatchObject({ statusCode: 403 });

      await expect(
        addSoapToEncounter(
          encounter._id.toString(),
          { subjective: 'abc', objective: 'def', assessment: 'ghi', plan: 'jkl' },
          fakePatientUser
        )
      ).rejects.toMatchObject({ statusCode: 403 });

      await expect(
        createMedicalProblem(
          testPatient._id.toString(),
          { title: 'Admin attempt', category: PROBLEM_CATEGORIES.ACUTE },
          fakeAdminUser
        )
      ).rejects.toMatchObject({ statusCode: 403 });
    });
  });

  describe('8. Comprehensive Clinical Security, E2E Flow, Isolation & Anonymization Tests', () => {
    it('must complete the full E2E flow: booked appointment -> encounter (attended) -> vitals -> SOAP -> diagnosis -> patient portal', async () => {
      if (!isDBConnected) return;
      // 1. Initially booked appointment
      const e2eAppointment = await Appointment.create({
        patientId: testPatient._id,
        practitionerId: testDoctor._id,
        specialty: 'Internal Medicine',
        office: 'E2E Office',
        date: new Date('2026-11-20T00:00:00.000Z'),
        startTime: '15:00',
        endTime: '15:30',
        status: APPOINTMENT_STATUS.BOOKED
      });

      try {
        // 2. Practitioner opens the clinical encounter linked to the appointment
        const resEncounter = await request(app)
          .post('/api/v1/encounters')
          .set('Authorization', `Bearer ${practitionerToken}`)
          .send({
            appointmentId: e2eAppointment._id.toString(),
            patientId: testPatient._id.toString(),
            reasonForVisit: 'Comprehensive E2E metabolic syndrome checkup'
          });
        expect(resEncounter.status).toBe(201);
        const encounterId = resEncounter.body.data._id;

        // 3. Practitioner records vital signs
        const resVitals = await request(app)
          .post(`/api/v1/encounters/${encounterId}/vitals`)
          .set('Authorization', `Bearer ${practitionerToken}`)
          .send({
            systolicBP: 132,
            diastolicBP: 84,
            weight: 81.2,
            temperature: 36.4
          });
        expect(resVitals.status).toBe(200);

        // 4. Practitioner records SOAP progress note with prescription in plan
        const resSoap = await request(app)
          .post(`/api/v1/encounters/${encounterId}/soap`)
          .set('Authorization', `Bearer ${practitionerToken}`)
          .send({
            subjective: 'Patient reports intense thirst and polyuria over the past 2 weeks.',
            objective: 'Elevated BMI, in-office capillary blood glucose 195 mg/dL.',
            assessment: 'New-onset Type 2 Diabetes Mellitus associated with metabolic syndrome.',
            plan: 'Prescription: Metformin 850mg 1 tablet with lunch and dinner. Low-glycemic diet.'
          });
        expect(resSoap.status).toBe(200);

        // 5. Practitioner registers chronic diagnosis linked to the encounter
        const resProblem = await request(app)
          .post(`/api/v1/patients/${testPatient._id.toString()}/medical-problems`)
          .set('Authorization', `Bearer ${practitionerToken}`)
          .send({
            encounterId,
            title: 'Type 2 Diabetes Mellitus',
            category: PROBLEM_CATEGORIES.CHRONIC
          });
        expect(resProblem.status).toBe(201);

        // 6. Patient queries their read-only medical history portal
        const resHistory = await request(app)
          .get('/api/v1/patients/me/medical-history')
          .set('Authorization', `Bearer ${patientToken}`);

        expect(resHistory.status).toBe(200);
        const { encounters, medicalProblems, prescriptions } = resHistory.body.data;

        expect(encounters.length).toBe(1);
        expect(encounters[0]._id).toBe(encounterId);
        expect(encounters[0].appointmentId.status).toBe(APPOINTMENT_STATUS.ATTENDED);
        expect(encounters[0].vitals.weight).toBe(81.2);
        expect(encounters[0].soap.assessment).toContain('Type 2 Diabetes Mellitus');

        expect(medicalProblems.length).toBe(1);
        expect(medicalProblems[0].title).toBe('Type 2 Diabetes Mellitus');
        expect(medicalProblems[0].encounterId).toBe(encounterId);

        expect(prescriptions.length).toBe(1);
        expect(prescriptions[0].encounterId).toBe(encounterId);
        expect(prescriptions[0].planInstructions).toContain('Metformin 850mg');
      } finally {
        await Appointment.deleteOne({ _id: e2eAppointment._id });
      }
    });

    it('GET /api/v1/patients/me/medical-history must ignore any malicious patientId query param and always use the JWT token', async () => {
      if (!isDBConnected) return;
      const victimPatient = await Patient.create({
        dni: '66554433',
        firstName: 'Isolated',
        lastName: 'Victim',
        birthDate: new Date('1980-01-01'),
        gender: 'F'
      });

      try {
        await MedicalProblem.create({
          patientId: victimPatient._id,
          practitionerId: testDoctor._id,
          title: 'Secret Victim Diagnosis',
          category: PROBLEM_CATEGORIES.CHRONIC
        });

        // Attacker authenticated as testPatient attempts to inject victim's patientId via query string
        const res = await request(app)
          .get(
            `/api/v1/patients/me/medical-history?patientId=${victimPatient._id.toString()}&id=${victimPatient._id.toString()}`
          )
          .set('Authorization', `Bearer ${patientToken}`);

        expect(res.status).toBe(200);
        expect(res.body.data.patient._id).toBe(testPatient._id.toString());
        expect(res.body.data.medicalProblems).toHaveLength(0);
      } finally {
        await MedicalProblem.deleteMany({ patientId: victimPatient._id });
        await Patient.deleteOne({ _id: victimPatient._id });
      }
    });

    it('must reject with 400 Bad Request creating encounters or diagnoses if the practitioner is inactive', async () => {
      if (!isDBConnected) return;
      const inactiveUser = await User.create({
        email: 'dr.inactive@vitalis-clinical-test.com',
        password: 'Password123!',
        role: ROLES.PRACTITIONER
      });

      const inactiveDoctor = await Practitioner.create({
        userId: inactiveUser._id,
        licenseNumber: 'MN-CLINICA-INACTIVE',
        firstName: 'Suspended',
        lastName: 'Practitioner',
        specialties: ['Internal Medicine'],
        isActive: false
      });

      const inactivePractitionerToken = signAccessToken({
        sub: inactiveUser._id.toString(),
        email: inactiveUser.email,
        role: ROLES.PRACTITIONER,
        profileId: inactiveDoctor._id.toString()
      });

      try {
        const resEnc = await request(app)
          .post('/api/v1/encounters')
          .set('Authorization', `Bearer ${inactivePractitionerToken}`)
          .send({
            patientId: testPatient._id.toString(),
            reasonForVisit: 'Attempt with inactive practitioner'
          });

        const resProb = await request(app)
          .post(`/api/v1/patients/${testPatient._id.toString()}/medical-problems`)
          .set('Authorization', `Bearer ${inactivePractitionerToken}`)
          .send({
            title: 'Diagnosis with inactive practitioner',
            category: PROBLEM_CATEGORIES.ACUTE
          });

        expect(resEnc.status).toBe(400);
        expect(resProb.status).toBe(400);
      } finally {
        await Practitioner.deleteOne({ _id: inactiveDoctor._id });
        await User.deleteOne({ _id: inactiveUser._id });
      }
    });

    it('HTTP logger must anonymize SOAP notes, vital signs and diagnoses in compliance with privacy regulations', async () => {
      if (!isDBConnected) return;
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

      try {
        const fakeId = new mongoose.Types.ObjectId().toString();

        await request(app)
          .post(`/api/v1/encounters/${fakeId}/soap`)
          .set('Authorization', `Bearer ${practitionerToken}`)
          .send({
            subjective: 'CONFIDENTIAL_SUBJECTIVE_SECRET',
            objective: 'CONFIDENTIAL_OBJECTIVE_SECRET',
            assessment: 'CONFIDENTIAL_ASSESSMENT_SECRET',
            plan: 'CONFIDENTIAL_PLAN_PRESCRIPTION_SECRET'
          });

        await request(app)
          .post(`/api/v1/patients/${fakeId}/medical-problems`)
          .set('Authorization', `Bearer ${practitionerToken}`)
          .send({
            title: 'CONFIDENTIAL_CONDITION_DO_NOT_LOG',
            category: PROBLEM_CATEGORIES.CHRONIC
          });

        const loggedOutput = warnSpy.mock.calls.map((args) => args.join(' ')).join('\n');

        expect(loggedOutput).toContain('***REDACTED***');
        expect(loggedOutput).not.toContain('CONFIDENTIAL_SUBJECTIVE_SECRET');
        expect(loggedOutput).not.toContain('CONFIDENTIAL_OBJECTIVE_SECRET');
        expect(loggedOutput).not.toContain('CONFIDENTIAL_ASSESSMENT_SECRET');
        expect(loggedOutput).not.toContain('CONFIDENTIAL_PLAN_PRESCRIPTION_SECRET');
        expect(loggedOutput).not.toContain('CONFIDENTIAL_CONDITION_DO_NOT_LOG');
      } finally {
        warnSpy.mockRestore();
      }
    });
  });

  describe('9. Clinical Module OpenAPI / Swagger Contract', () => {
    it('must document complete Medical History schemas and endpoints in src/docs/swagger.json', () => {
      const swaggerPath = path.resolve(process.cwd(), 'src/docs/swagger.json');
      const swaggerDoc = JSON.parse(fs.readFileSync(swaggerPath, 'utf-8'));

      // Verify clinical component schemas
      expect(swaggerDoc.components.schemas.FormVitals).toBeDefined();
      expect(swaggerDoc.components.schemas.FormSoap).toBeDefined();
      expect(swaggerDoc.components.schemas.Encounter).toBeDefined();
      expect(swaggerDoc.components.schemas.MedicalProblem).toBeDefined();

      // Verify clinical module and patient portal paths
      expect(swaggerDoc.paths['/patients/me/medical-history']).toBeDefined();
      expect(swaggerDoc.paths['/patients/me/medical-history'].get).toBeDefined();

      expect(swaggerDoc.paths['/encounters']).toBeDefined();
      expect(swaggerDoc.paths['/encounters'].post).toBeDefined();
      expect(swaggerDoc.paths['/encounters'].get).toBeDefined();

      expect(swaggerDoc.paths['/encounters/{id}/vitals']).toBeDefined();
      expect(swaggerDoc.paths['/encounters/{id}/vitals'].post).toBeDefined();

      expect(swaggerDoc.paths['/encounters/{id}/soap']).toBeDefined();
      expect(swaggerDoc.paths['/encounters/{id}/soap'].post).toBeDefined();

      expect(swaggerDoc.paths['/patients/{id}/medical-problems']).toBeDefined();
      expect(swaggerDoc.paths['/patients/{id}/medical-problems'].post).toBeDefined();
      expect(swaggerDoc.paths['/patients/{id}/medical-problems'].get).toBeDefined();
    });
  });
});
