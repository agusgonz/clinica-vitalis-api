import mongoose from 'mongoose';
import { jest } from '@jest/globals';
import { config } from '../src/config/env.js';
import { User } from '../src/modules/auth/user.model.js';
import { Patient } from '../src/modules/patients/patient.model.js';
import { Practitioner } from '../src/modules/practitioners/practitioner.model.js';
import { Schedule } from '../src/modules/schedules/schedule.model.js';
import { Appointment } from '../src/modules/appointments/appointment.model.js';
import { Encounter } from '../src/modules/clinical/encounter.model.js';
import { MedicalProblem } from '../src/modules/clinical/medicalProblem.model.js';
import { ROLES } from '../src/constants/roles.js';
import { seedDemoData, runDemoSeed } from '../src/scripts/seedDemo.js';

describe('Test Suite: Demo Dataset CLI Seed', () => {
  const originalAdmin = { ...config.initialAdmin };

  afterEach(() => {
    jest.restoreAllMocks();
    config.initialAdmin = { ...originalAdmin };
  });

  it('seedDemoData must be idempotent when all demo entities already exist', async () => {
    config.initialAdmin = {
      email: 'admin@vitalis.example',
      password: 'ChangeMeDev123!'
    };

    jest.spyOn(User, 'findOne').mockResolvedValue({
      _id: 'admin-id',
      email: 'admin@vitalis.example',
      role: ROLES.ADMIN,
      isActive: true
    });
    jest.spyOn(Practitioner, 'findOne').mockResolvedValue({
      _id: new mongoose.Types.ObjectId(),
      specialties: ['Cardiology']
    });
    jest.spyOn(Schedule, 'findOne').mockResolvedValue({ _id: new mongoose.Types.ObjectId() });
    jest.spyOn(Patient, 'findOne').mockResolvedValue({ _id: new mongoose.Types.ObjectId() });
    jest.spyOn(Appointment, 'findOne').mockResolvedValue({
      _id: new mongoose.Types.ObjectId(),
      patientId: new mongoose.Types.ObjectId(),
      practitionerId: new mongoose.Types.ObjectId(),
      date: new Date()
    });
    jest.spyOn(Encounter, 'findOne').mockResolvedValue({ _id: new mongoose.Types.ObjectId() });
    jest.spyOn(MedicalProblem, 'findOne').mockResolvedValue({ _id: new mongoose.Types.ObjectId() });

    const createPractitionerSpy = jest.spyOn(Practitioner, 'create');
    const createPatientSpy = jest.spyOn(Patient, 'create');
    const createScheduleSpy = jest.spyOn(Schedule, 'create');
    const createAppointmentSpy = jest.spyOn(Appointment, 'create');
    const createEncounterSpy = jest.spyOn(Encounter, 'create');
    const createProblemSpy = jest.spyOn(MedicalProblem, 'create');

    const summary = await seedDemoData();

    expect(summary).toMatchObject({
      adminEmail: 'admin@vitalis.example',
      adminStatus: 'existing',
      practitionersCreated: 0,
      patientsCreated: 0,
      schedulesCreated: 0,
      appointmentsCreated: 0,
      encountersCreated: 0,
      problemsCreated: 0
    });
    expect(createPractitionerSpy).not.toHaveBeenCalled();
    expect(createPatientSpy).not.toHaveBeenCalled();
    expect(createScheduleSpy).not.toHaveBeenCalled();
    expect(createAppointmentSpy).not.toHaveBeenCalled();
    expect(createEncounterSpy).not.toHaveBeenCalled();
    expect(createProblemSpy).not.toHaveBeenCalled();
  });

  it('runDemoSeed must exit with code 1 when MongoDB is unavailable', async () => {
    jest.spyOn(mongoose, 'connect').mockRejectedValue(new Error('Connection refused'));
    jest.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {});

    await runDemoSeed();

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errorSpy).toHaveBeenCalled();
  });
});
