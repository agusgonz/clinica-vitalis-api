import path from 'path';
import { fileURLToPath } from 'url';
import { connectDB, disconnectDB } from '../config/db.js';
import { config } from '../config/env.js';
import { ensureAdminUser } from './seed.js';
import { User } from '../modules/auth/user.model.js';
import { Patient } from '../modules/patients/patient.model.js';
import { Practitioner } from '../modules/practitioners/practitioner.model.js';
import { Schedule } from '../modules/schedules/schedule.model.js';
import { Appointment } from '../modules/appointments/appointment.model.js';
import { Encounter } from '../modules/clinical/encounter.model.js';
import { MedicalProblem } from '../modules/clinical/medicalProblem.model.js';
import { ROLES } from '../constants/roles.js';
import { GENDERS } from '../constants/genders.js';
import { APPOINTMENT_STATUS } from '../constants/appointmentStatus.js';
import { PROBLEM_CATEGORIES } from '../constants/problemCategories.js';

const DEMO_PASSWORD = process.env.DEMO_USER_PASSWORD || 'DemoPass123!';

const DEMO_PRACTITIONERS = [
  {
    email: 'roberto.gomez@vitalis.example',
    licenseNumber: 'MP-11421',
    firstName: 'Roberto',
    lastName: 'Gomez',
    specialties: ['Cardiology'],
    office: 'Office 201'
  },
  {
    email: 'laura.fernandez@vitalis.example',
    licenseNumber: 'MP-11875',
    firstName: 'Laura',
    lastName: 'Fernandez',
    specialties: ['Pediatrics'],
    office: 'Office 202'
  },
  {
    email: 'martin.herrera@vitalis.example',
    licenseNumber: 'MP-11930',
    firstName: 'Martin',
    lastName: 'Herrera',
    specialties: ['General Medicine'],
    office: 'Office 203'
  }
];

const DEMO_PATIENTS = [
  {
    email: 'maria.gonzalez@vitalis.example',
    dni: '34567890',
    firstName: 'Maria',
    lastName: 'Gonzalez',
    birthDate: new Date('1989-04-12T00:00:00.000Z'),
    gender: GENDERS.FEMALE,
    phone: '+54 9 261 555-0101',
    address: 'Av. San Martin 1240, Mendoza'
  },
  {
    email: 'juan.perez@vitalis.example',
    dni: '36123456',
    firstName: 'Juan',
    lastName: 'Perez',
    birthDate: new Date('1992-08-23T00:00:00.000Z'),
    gender: GENDERS.MALE,
    phone: '+54 9 261 555-0102',
    address: 'Belgrano 450, Mendoza'
  },
  {
    email: 'lucia.ramirez@vitalis.example',
    dni: '40945120',
    firstName: 'Lucia',
    lastName: 'Ramirez',
    birthDate: new Date('1998-11-05T00:00:00.000Z'),
    gender: GENDERS.FEMALE,
    phone: '+54 9 261 555-0103',
    address: 'Sarmiento 890, Mendoza'
  }
];

const utcMidnightOffsetDays = (offsetDays) => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offsetDays));
};

const ensurePractitioner = async (spec) => {
  let practitioner = await Practitioner.findOne({ licenseNumber: spec.licenseNumber });
  if (practitioner) {
    return { practitioner, created: false };
  }

  let user = await User.findOne({ email: spec.email });
  if (!user) {
    user = await User.create({
      email: spec.email,
      password: DEMO_PASSWORD,
      role: ROLES.PRACTITIONER,
      isActive: true
    });
  }

  practitioner = await Practitioner.create({
    userId: user._id,
    licenseNumber: spec.licenseNumber,
    firstName: spec.firstName,
    lastName: spec.lastName,
    specialties: spec.specialties,
    isActive: true
  });

  user.profileModel = 'Practitioner';
  user.profileId = practitioner._id;
  await user.save();

  return { practitioner, created: true };
};

const ensurePatient = async (spec) => {
  let patient = await Patient.findOne({ dni: spec.dni });
  if (patient) {
    return { patient, created: false };
  }

  let user = await User.findOne({ email: spec.email });
  if (!user) {
    user = await User.create({
      email: spec.email,
      password: DEMO_PASSWORD,
      role: ROLES.PATIENT,
      isActive: true
    });
  }

  patient = await Patient.create({
    userId: user._id,
    dni: spec.dni,
    firstName: spec.firstName,
    lastName: spec.lastName,
    birthDate: spec.birthDate,
    gender: spec.gender,
    phone: spec.phone,
    address: spec.address
  });

  user.profileModel = 'Patient';
  user.profileId = patient._id;
  await user.save();

  return { patient, created: true };
};

const ensureWeeklySchedules = async (practitioner, office) => {
  let createdCount = 0;
  // Monday (1) through Friday (5)
  for (let dayOfWeek = 1; dayOfWeek <= 5; dayOfWeek += 1) {
    const existing = await Schedule.findOne({
      practitionerId: practitioner._id,
      dayOfWeek,
      startTime: '09:00',
      endTime: '13:00'
    });

    if (!existing) {
      await Schedule.create({
        practitionerId: practitioner._id,
        dayOfWeek,
        startTime: '09:00',
        endTime: '13:00',
        slotDurationMinutes: 30,
        office,
        isActive: true
      });
      createdCount += 1;
    }
  }
  return createdCount;
};

const ensureAppointment = async (payload) => {
  const existing = await Appointment.findOne({
    patientId: payload.patientId,
    practitionerId: payload.practitionerId,
    date: payload.date,
    startTime: payload.startTime
  });

  if (existing) {
    return { appointment: existing, created: false };
  }

  const appointment = await Appointment.create(payload);
  return { appointment, created: true };
};

const ensureEncounterAndProblems = async ({
  appointment,
  vitals,
  soap,
  reasonForVisit,
  problem
}) => {
  let encounter = await Encounter.findOne({ appointmentId: appointment._id });
  let createdEncounter = false;

  if (!encounter) {
    encounter = await Encounter.create({
      appointmentId: appointment._id,
      patientId: appointment.patientId,
      practitionerId: appointment.practitionerId,
      reasonForVisit,
      vitals,
      soap,
      date: appointment.date
    });
    createdEncounter = true;
  }

  let createdProblem = false;
  if (problem) {
    const existingProblem = await MedicalProblem.findOne({
      patientId: appointment.patientId,
      encounterId: encounter._id,
      title: problem.title
    });

    if (!existingProblem) {
      await MedicalProblem.create({
        patientId: appointment.patientId,
        practitionerId: appointment.practitionerId,
        encounterId: encounter._id,
        title: problem.title,
        category: problem.category,
        diagnosisDate: appointment.date,
        isActive: true
      });
      createdProblem = true;
    }
  }

  return { createdEncounter, createdProblem };
};

/**
 * Idempotently populates demo domain records (admin, practitioners, patients,
 * weekly schedules, appointments, clinical encounters, and medical problems).
 *
 * @returns {Promise<object>} Summary of seeded records
 */
export const seedDemoData = async () => {
  const { adminEmail, status: adminStatus } = await ensureAdminUser();

  const practitioners = [];
  let practitionersCreated = 0;
  let schedulesCreated = 0;

  for (const spec of DEMO_PRACTITIONERS) {
    const { practitioner, created } = await ensurePractitioner(spec);
    if (created) practitionersCreated += 1;
    schedulesCreated += await ensureWeeklySchedules(practitioner, spec.office);
    practitioners.push({ doc: practitioner, spec });
  }

  const patients = [];
  let patientsCreated = 0;
  for (const spec of DEMO_PATIENTS) {
    const { patient, created } = await ensurePatient(spec);
    if (created) patientsCreated += 1;
    patients.push(patient);
  }

  const pastDate1 = utcMidnightOffsetDays(-14);
  const pastDate2 = utcMidnightOffsetDays(-7);
  const futureDate1 = utcMidnightOffsetDays(3);
  const futureDate2 = utcMidnightOffsetDays(5);

  const appointmentSpecs = [
    {
      patientId: patients[0]._id,
      practitionerId: practitioners[0].doc._id,
      specialty: practitioners[0].spec.specialties[0],
      office: practitioners[0].spec.office,
      date: pastDate1,
      startTime: '09:00',
      endTime: '09:30',
      status: APPOINTMENT_STATUS.ATTENDED,
      clinical: {
        reasonForVisit: 'Annual cardiovascular check-up',
        vitals: { systolicBP: 124, diastolicBP: 80, weight: 64.5, temperature: 36.6 },
        soap: {
          subjective: 'Patient reports occasional mild headaches over the past two weeks.',
          objective: 'Regular heart rate 72 bpm, no murmurs, clear lung fields.',
          assessment: 'Borderline elevated blood pressure under observation.',
          plan: 'Low-sodium diet, daily home BP log, follow-up in 30 days.'
        },
        problem: { title: 'Borderline Hypertension', category: PROBLEM_CATEGORIES.CHRONIC }
      }
    },
    {
      patientId: patients[1]._id,
      practitionerId: practitioners[2].doc._id,
      specialty: practitioners[2].spec.specialties[0],
      office: practitioners[2].spec.office,
      date: pastDate2,
      startTime: '10:00',
      endTime: '10:30',
      status: APPOINTMENT_STATUS.ATTENDED,
      clinical: {
        reasonForVisit: 'Seasonal respiratory symptoms',
        vitals: { systolicBP: 118, diastolicBP: 76, weight: 76.0, temperature: 37.9 },
        soap: {
          subjective: 'Dry cough and mild sore throat for 48 hours.',
          objective: 'Mild pharyngeal erythema, normal oxygen saturation 98%.',
          assessment: 'Acute viral upper respiratory tract infection.',
          plan: 'Hydration, symptomatic analgesia, return if fever persists >72h.'
        },
        problem: { title: 'Acute Viral Pharyngitis', category: PROBLEM_CATEGORIES.ACUTE }
      }
    },
    {
      patientId: patients[0]._id,
      practitionerId: practitioners[0].doc._id,
      specialty: practitioners[0].spec.specialties[0],
      office: practitioners[0].spec.office,
      date: futureDate1,
      startTime: '09:30',
      endTime: '10:00',
      status: APPOINTMENT_STATUS.BOOKED
    },
    {
      patientId: patients[2]._id,
      practitionerId: practitioners[1].doc._id,
      specialty: practitioners[1].spec.specialties[0],
      office: practitioners[1].spec.office,
      date: futureDate2,
      startTime: '11:00',
      endTime: '11:30',
      status: APPOINTMENT_STATUS.BOOKED
    },
    {
      patientId: patients[1]._id,
      practitionerId: practitioners[2].doc._id,
      specialty: practitioners[2].spec.specialties[0],
      office: practitioners[2].spec.office,
      date: futureDate2,
      startTime: '11:30',
      endTime: '12:00',
      status: APPOINTMENT_STATUS.CANCELLED,
      cancellationReason: 'Schedule conflict reported by patient'
    }
  ];

  let appointmentsCreated = 0;
  let encountersCreated = 0;
  let problemsCreated = 0;

  for (const item of appointmentSpecs) {
    const { clinical, ...apptPayload } = item;
    const { appointment, created } = await ensureAppointment(apptPayload);
    if (created) appointmentsCreated += 1;

    if (clinical) {
      const result = await ensureEncounterAndProblems({ appointment, ...clinical });
      if (result.createdEncounter) encountersCreated += 1;
      if (result.createdProblem) problemsCreated += 1;
    }
  }

  return {
    adminEmail,
    adminStatus,
    practitionersCreated,
    patientsCreated,
    schedulesCreated,
    appointmentsCreated,
    encountersCreated,
    problemsCreated
  };
};

export const runDemoSeed = async () => {
  console.log('\n=============================================================');
  console.log('[Clinica Vitalis] Seeding demo dataset');
  console.log(`Environment: ${config.nodeEnv}`);
  console.log('=============================================================\n');

  const conn = await connectDB();
  if (!conn) {
    console.error('Error: Unable to connect to MongoDB to run demo seed.');
    process.exit(1);
    return;
  }

  try {
    const summary = await seedDemoData();
    console.log(`Admin (${summary.adminEmail}): ${summary.adminStatus}`);
    console.log(`Practitioners created: ${summary.practitionersCreated}`);
    console.log(`Patients created:      ${summary.patientsCreated}`);
    console.log(`Schedule blocks added: ${summary.schedulesCreated}`);
    console.log(`Appointments created:  ${summary.appointmentsCreated}`);
    console.log(`Encounters created:    ${summary.encountersCreated}`);
    console.log(`Medical problems:      ${summary.problemsCreated}`);
    console.log('\nDemo credentials (practitioners & patients):');
    console.log('  Practitioner: roberto.gomez@vitalis.example');
    console.log('  Patient:      maria.gonzalez@vitalis.example');
    console.log('  Password:     [DEMO_USER_PASSWORD or local default "DemoPass123!"]');
    console.log('\nSwagger UI: http://localhost:' + config.port + '/api/docs\n');
  } catch (error) {
    console.error(`Demo seed failed: ${error.message}`);
    process.exit(1);
  } finally {
    await disconnectDB();
  }
};

const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  runDemoSeed();
}
