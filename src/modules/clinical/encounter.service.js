import mongoose from 'mongoose';
import { Encounter } from './encounter.model.js';
import { MedicalProblem } from './medicalProblem.model.js';
import { Appointment } from '../appointments/appointment.model.js';
import { Patient } from '../patients/patient.model.js';
import { Practitioner } from '../practitioners/practitioner.model.js';
import { ApiError } from '../../utils/apiError.js';
import { APPOINTMENT_STATUS } from '../../constants/appointmentStatus.js';
import { ROLES } from '../../constants/roles.js';

/**
 * Resolves the authenticated practitioner's ID from the request body or JWT session
 */
const resolvePractitionerId = async (bodyPractitionerId, currentUser) => {
  if (bodyPractitionerId) {
    return bodyPractitionerId;
  }

  if (currentUser?.profileId && mongoose.Types.ObjectId.isValid(currentUser.profileId)) {
    return currentUser.profileId;
  }

  if (currentUser?.id && mongoose.Types.ObjectId.isValid(currentUser.id)) {
    const practitionerByUser = await Practitioner.findOne({ userId: currentUser.id });
    if (practitionerByUser) {
      return practitionerByUser._id;
    }
  }

  throw new ApiError(
    400,
    'Practitioner ID is required or session user does not have a linked medical profile'
  );
};

/**
 * Creates a new clinical encounter and transitions the associated appointment to 'attended'
 *
 * @param {Object} encounterData - { appointmentId, patientId, practitionerId, reasonForVisit }
 * @param {Object} currentUser - Authenticated user with practitioner role
 * @returns {Promise<Object>} Created clinical encounter
 */
export const createEncounter = async (encounterData, currentUser) => {
  if (currentUser && currentUser.role !== ROLES.PRACTITIONER) {
    throw new ApiError(403, 'Forbidden access: only practitioners can record clinical encounters');
  }

  const { appointmentId, patientId, reasonForVisit } = encounterData;

  // 1. Resolve and validate practitioner existence and active status
  const targetPractitionerId = await resolvePractitionerId(
    encounterData.practitionerId,
    currentUser
  );
  const practitioner = await Practitioner.findById(targetPractitionerId);
  if (!practitioner) {
    throw new ApiError(404, 'Healthcare practitioner not found');
  }
  if (!practitioner.isActive) {
    throw new ApiError(400, 'Healthcare practitioner is inactive');
  }

  // 2. Validate patient existence
  const patient = await Patient.findById(patientId);
  if (!patient) {
    throw new ApiError(404, 'Patient not found');
  }

  // 3. If an appointment is linked, validate consistency and prepare transition to 'attended'
  let appointment = null;
  if (appointmentId) {
    appointment = await Appointment.findById(appointmentId);
    if (!appointment) {
      throw new ApiError(404, 'Associated medical appointment not found');
    }

    if (appointment.patientId.toString() !== patient._id.toString()) {
      throw new ApiError(400, 'The specified patient does not match the appointment patient');
    }

    if (appointment.status === APPOINTMENT_STATUS.CANCELLED) {
      throw new ApiError(400, 'Cannot record a clinical encounter for a cancelled appointment');
    }

    if (appointment.status === APPOINTMENT_STATUS.ATTENDED) {
      throw new ApiError(409, 'The specified appointment has already been attended');
    }
  }

  // 4. Create and persist the clinical encounter
  const encounter = await Encounter.create({
    appointmentId: appointment ? appointment._id : null,
    patientId: patient._id,
    practitionerId: practitioner._id,
    reasonForVisit
  });

  // 5. Transition the linked appointment status to 'attended'
  if (appointment) {
    appointment.status = APPOINTMENT_STATUS.ATTENDED;
    await appointment.save();
  }

  return encounter;
};

/**
 * Lists clinical encounters filtered by patient, practitioner, or date
 *
 * @param {Object} query - { patientId, practitionerId, date, page, limit }
 * @returns {Promise<Object>} { encounters, page, limit, total, totalPages }
 */
export const getEncounters = async (query = {}) => {
  const page = parseInt(query.page, 10) || 1;
  const limit = parseInt(query.limit, 10) || 10;
  const skip = (page - 1) * limit;

  const filter = {};
  if (query.patientId) {
    filter.patientId = query.patientId;
  }
  if (query.practitionerId) {
    filter.practitionerId = query.practitionerId;
  }
  if (query.date) {
    const [year, month, day] = query.date.split('-').map(Number);
    const startOfDay = new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0));
    const endOfDay = new Date(Date.UTC(year, month - 1, day, 23, 59, 59, 999));
    filter.date = { $gte: startOfDay, $lte: endOfDay };
  }

  const [encounters, total] = await Promise.all([
    Encounter.find(filter)
      .populate('patientId', 'firstName lastName dni birthDate gender')
      .populate('practitionerId', 'firstName lastName licenseNumber specialties')
      .sort({ date: -1 })
      .skip(skip)
      .limit(limit),
    Encounter.countDocuments(filter)
  ]);

  return {
    encounters,
    page,
    limit,
    total,
    totalPages: Math.ceil(total / limit)
  };
};

/**
 * Records vital signs (FormVitals) on an existing clinical encounter
 *
 * @param {string} encounterId - Clinical encounter ID
 * @param {Object} vitalsData - { systolicBP, diastolicBP, weight, temperature }
 * @returns {Promise<Object>} Updated encounter with vital signs
 */
export const addVitalsToEncounter = async (encounterId, vitalsData, currentUser) => {
  if (currentUser && currentUser.role !== ROLES.PRACTITIONER) {
    throw new ApiError(403, 'Forbidden access: only practitioners can record vital signs');
  }

  const encounter = await Encounter.findById(encounterId);
  if (!encounter) {
    throw new ApiError(404, 'Clinical encounter not found');
  }

  encounter.vitals = {
    systolicBP: vitalsData.systolicBP,
    diastolicBP: vitalsData.diastolicBP,
    weight: vitalsData.weight,
    temperature: vitalsData.temperature
  };

  await encounter.save();
  return encounter;
};

/**
 * Records structured medical progress notes (FormSoap) on an existing clinical encounter
 *
 * @param {string} encounterId - Clinical encounter ID
 * @param {Object} soapData - { subjective, objective, assessment, plan }
 * @returns {Promise<Object>} Updated encounter with SOAP note
 */
export const addSoapToEncounter = async (encounterId, soapData, currentUser) => {
  if (currentUser && currentUser.role !== ROLES.PRACTITIONER) {
    throw new ApiError(403, 'Forbidden access: only practitioners can record SOAP progress notes');
  }

  const encounter = await Encounter.findById(encounterId);
  if (!encounter) {
    throw new ApiError(404, 'Clinical encounter not found');
  }

  encounter.soap = {
    subjective: soapData.subjective,
    objective: soapData.objective,
    assessment: soapData.assessment,
    plan: soapData.plan
  };

  await encounter.save();
  return encounter;
};

/**
 * Records and categorizes a diagnosis or medical problem associated with a patient
 *
 * @param {string} patientId - Patient ID from route params
 * @param {Object} problemData - { practitionerId, encounterId, title, category, diagnosisDate, isActive }
 * @param {Object} currentUser - Authenticated user with practitioner role
 * @returns {Promise<Object>} Created MedicalProblem
 */
export const createMedicalProblem = async (patientId, problemData, currentUser) => {
  if (currentUser && currentUser.role !== ROLES.PRACTITIONER) {
    throw new ApiError(403, 'Forbidden access: only practitioners can record medical diagnoses');
  }

  // 1. Resolve and validate practitioner existence and active status
  const targetPractitionerId = await resolvePractitionerId(problemData.practitionerId, currentUser);
  const practitioner = await Practitioner.findById(targetPractitionerId);
  if (!practitioner) {
    throw new ApiError(404, 'Healthcare practitioner not found');
  }
  if (!practitioner.isActive) {
    throw new ApiError(400, 'Healthcare practitioner is inactive');
  }

  // 2. Validate patient existence
  const patient = await Patient.findById(patientId);
  if (!patient) {
    throw new ApiError(404, 'Patient not found');
  }

  // 3. If an optional encounterId is provided, verify existence and patient ownership
  let encounter = null;
  if (problemData.encounterId) {
    encounter = await Encounter.findById(problemData.encounterId);
    if (!encounter) {
      throw new ApiError(404, 'Associated clinical encounter not found');
    }
    if (encounter.patientId.toString() !== patient._id.toString()) {
      throw new ApiError(
        400,
        'The indicated clinical encounter does not belong to the specified patient'
      );
    }
  }

  // 4. Create and persist the medical problem
  const medicalProblem = await MedicalProblem.create({
    patientId: patient._id,
    practitionerId: practitioner._id,
    encounterId: encounter ? encounter._id : null,
    title: problemData.title,
    category: problemData.category,
    ...(problemData.diagnosisDate && {
      diagnosisDate: new Date(problemData.diagnosisDate)
    }),
    ...(problemData.isActive !== undefined && { isActive: problemData.isActive })
  });

  return medicalProblem;
};

/**
 * Retrieves the historical list of medical problems (diagnoses) for a patient.
 * Includes anti-IDOR validation when queried by a user with 'patient' role.
 *
 * @param {string} patientId - ID of the patient to query
 * @param {Object} query - { category, isActive }
 * @param {Object} currentUser - Authenticated user
 * @returns {Promise<Array>} List of medical problems
 */
export const getMedicalProblemsByPatient = async (patientId, query = {}, currentUser) => {
  // IDOR prevention: a patient can only query their own diagnoses
  if (currentUser?.role === ROLES.PATIENT) {
    if (!currentUser.patientId || currentUser.patientId.toString() !== patientId.toString()) {
      throw new ApiError(
        403,
        'Forbidden access: you do not have permission to view diagnoses of another patient'
      );
    }
  }

  const patient = await Patient.findById(patientId);
  if (!patient) {
    throw new ApiError(404, 'Patient not found');
  }

  const filter = { patientId: patient._id };
  if (query.category) {
    filter.category = query.category;
  }
  if (query.isActive !== undefined) {
    filter.isActive = query.isActive;
  }

  const problems = await MedicalProblem.find(filter)
    .populate('practitionerId', 'firstName lastName licenseNumber specialties')
    .sort({ diagnosisDate: -1, createdAt: -1 });

  return problems;
};

/**
 * Retrieves the complete medical history in strict read-only mode for the authenticated patient.
 * Resolves identity exclusively from the verified JWT token (IDOR mitigation).
 *
 * @param {Object} currentUser - Authenticated user with patient role
 * @returns {Promise<Object>} { patient, encounters, medicalProblems, prescriptions }
 */
export const getMyMedicalHistory = async (currentUser) => {
  let targetPatientId = currentUser?.patientId || currentUser?.profileId;

  if (!targetPatientId && currentUser?.id && mongoose.Types.ObjectId.isValid(currentUser.id)) {
    const patientByUser = await Patient.findOne({ userId: currentUser.id });
    if (patientByUser) {
      targetPatientId = patientByUser._id;
    }
  }

  if (!targetPatientId || !mongoose.Types.ObjectId.isValid(targetPatientId)) {
    throw new ApiError(400, 'Session user does not have a valid linked patient profile');
  }

  const patient = await Patient.findById(targetPatientId).lean();
  if (!patient) {
    throw new ApiError(404, 'Patient profile not found');
  }

  const [encounters, medicalProblems] = await Promise.all([
    Encounter.find({ patientId: patient._id })
      .populate('practitionerId', 'firstName lastName licenseNumber specialties')
      .populate('appointmentId', 'date startTime endTime office specialty status')
      .sort({ date: -1, createdAt: -1 })
      .lean(),
    MedicalProblem.find({ patientId: patient._id })
      .populate('practitionerId', 'firstName lastName licenseNumber specialties')
      .sort({ diagnosisDate: -1, createdAt: -1 })
      .lean()
  ]);

  // Extract therapeutic instructions and prescriptions recorded in the SOAP plan field
  const prescriptions = encounters
    .filter((enc) => enc.soap && enc.soap.plan)
    .map((enc) => ({
      encounterId: enc._id,
      date: enc.date,
      practitioner: enc.practitionerId,
      reasonForVisit: enc.reasonForVisit,
      planInstructions: enc.soap.plan
    }));

  return {
    patient: {
      _id: patient._id,
      dni: patient.dni,
      firstName: patient.firstName,
      lastName: patient.lastName,
      birthDate: patient.birthDate,
      gender: patient.gender,
      phone: patient.phone,
      address: patient.address
    },
    encounters,
    medicalProblems,
    prescriptions
  };
};
