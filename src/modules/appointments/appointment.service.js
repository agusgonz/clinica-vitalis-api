import mongoose from 'mongoose';
import { Appointment } from './appointment.model.js';
import { Patient } from '../patients/patient.model.js';
import { Practitioner } from '../practitioners/practitioner.model.js';
import { Schedule } from '../schedules/schedule.model.js';
import { ApiError } from '../../utils/apiError.js';
import { ROLES } from '../../constants/roles.js';
import { APPOINTMENT_STATUS } from '../../constants/appointmentStatus.js';

/**
 * Normalizes a 'YYYY-MM-DD' date string to a Date object at UTC midnight
 */
const parseNormalizedDate = (dateStr) => {
  const [year, month, day] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0));
};

/**
 * Normalizes a 'YYYY-MM-DD' date string to the end of the UTC day
 */
const parseEndOfDayUTC = (dateStr) => {
  const [year, month, day] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day, 23, 59, 59, 999));
};

/**
 * Resolves the Practitioner profile strictly from the authenticated JWT identity (anti-IDOR)
 */
const resolveAuthenticatedPractitioner = async (currentUser) => {
  if (currentUser?.profileId && mongoose.Types.ObjectId.isValid(currentUser.profileId)) {
    const practitioner = await Practitioner.findById(currentUser.profileId);
    if (practitioner) {
      return practitioner;
    }
  }

  const userId = currentUser?.id || currentUser?._id;
  if (userId && mongoose.Types.ObjectId.isValid(userId)) {
    const practitioner = await Practitioner.findOne({ userId });
    if (practitioner) {
      return practitioner;
    }
  }

  return null;
};

/**
 * Atomically books a medical appointment with collision prevention enforced by a unique index
 *
 * @param {Object} appointmentData - Appointment payload
 * @param {Object} currentUser - Authenticated session user
 * @returns {Promise<Object>} Created appointment
 */
export const createAppointment = async (appointmentData, currentUser) => {
  let targetPatientId;

  // 1. Secure patient resolution (IDOR mitigation)
  if (currentUser.role === ROLES.PATIENT) {
    if (!currentUser.patientId) {
      throw new ApiError(400, 'Session user does not have a linked patient profile');
    }
    targetPatientId = currentUser.patientId;
  } else if (currentUser.role === ROLES.ADMIN) {
    if (!appointmentData.patientId) {
      throw new ApiError(400, 'Patient ID is required for administrative booking');
    }
    targetPatientId = appointmentData.patientId;
  } else {
    throw new ApiError(403, 'Forbidden access: unauthorized role to book appointments');
  }

  // 2. Validate patient existence
  const patient = await Patient.findById(targetPatientId);
  if (!patient) {
    throw new ApiError(404, 'Patient not found');
  }

  // 3. Validate practitioner existence and active status
  const practitioner = await Practitioner.findById(appointmentData.practitionerId);
  if (!practitioner) {
    throw new ApiError(404, 'Healthcare practitioner not found');
  }
  if (!practitioner.isActive) {
    throw new ApiError(400, 'Healthcare practitioner is inactive');
  }

  const normalizedDate = parseNormalizedDate(appointmentData.date);

  // 4. Resolve default office and specialty if not provided
  let office = appointmentData.office;
  if (!office) {
    const [year, month, day] = appointmentData.date.split('-').map(Number);
    const dayOfWeek = new Date(year, month - 1, day).getDay();
    const scheduleDoc = await Schedule.findOne({
      practitionerId: practitioner._id,
      dayOfWeek,
      isActive: true
    });
    office = scheduleDoc ? scheduleDoc.office : 'General Office';
  }

  const specialty =
    appointmentData.specialty ||
    (practitioner.specialties && practitioner.specialties[0]) ||
    'General Medicine';

  // 5. Atomic creation protected against concurrent collisions (MongoDB code 11000)
  try {
    const newAppointment = new Appointment({
      patientId: targetPatientId,
      practitionerId: practitioner._id,
      specialty,
      office,
      date: normalizedDate,
      startTime: appointmentData.startTime,
      endTime: appointmentData.endTime,
      status: APPOINTMENT_STATUS.BOOKED
    });

    await newAppointment.save();
    return newAppointment;
  } catch (error) {
    if (error.code === 11000) {
      throw new ApiError(409, 'Selected slot is already booked by another patient');
    }
    throw error;
  }
};

/**
 * Retrieves appointments owned by the authenticated patient (IDOR prevention)
 *
 * @param {string} patientId - Session patient ID
 * @param {Object} query - Filters and pagination
 * @returns {Promise<Object>} { appointments, page, limit, total, totalPages }
 */
export const getMyAppointments = async (patientId, query = {}) => {
  const page = parseInt(query.page, 10) || 1;
  const limit = parseInt(query.limit, 10) || 10;
  const skip = (page - 1) * limit;

  const filter = { patientId };
  if (query.status) {
    filter.status = query.status;
  }

  const [appointments, total] = await Promise.all([
    Appointment.find(filter)
      .populate('practitionerId', 'firstName lastName licenseNumber specialties')
      .sort({ date: -1, startTime: -1 })
      .skip(skip)
      .limit(limit),
    Appointment.countDocuments(filter)
  ]);

  return {
    appointments,
    page,
    limit,
    total,
    totalPages: Math.ceil(total / limit)
  };
};

/**
 * Retrieves appointments assigned to the authenticated practitioner (IDOR prevention)
 *
 * @param {Object} currentUser - Authenticated session user
 * @param {Object} query - Filters (date, from, to, status) and pagination
 * @returns {Promise<Object>} { appointments, page, limit, total, totalPages }
 */
export const getPractitionerAppointments = async (currentUser, query = {}) => {
  if (!currentUser || currentUser.role !== ROLES.PRACTITIONER) {
    throw new ApiError(403, 'Forbidden access: exclusive to practitioner role');
  }

  if (query.from && query.to && query.from > query.to) {
    throw new ApiError(400, 'From date must be less than or equal to To date');
  }

  const practitioner = await resolveAuthenticatedPractitioner(currentUser);
  if (!practitioner) {
    throw new ApiError(404, 'Healthcare practitioner profile not found');
  }

  const page = parseInt(query.page, 10) || 1;
  const limit = parseInt(query.limit, 10) || 50;
  const skip = (page - 1) * limit;

  const filter = { practitionerId: practitioner._id };

  if (query.date) {
    filter.date = {
      $gte: parseNormalizedDate(query.date),
      $lte: parseEndOfDayUTC(query.date)
    };
  } else if (query.from || query.to) {
    filter.date = {};
    if (query.from) {
      filter.date.$gte = parseNormalizedDate(query.from);
    }
    if (query.to) {
      filter.date.$lte = parseEndOfDayUTC(query.to);
    }
  }

  if (query.status) {
    filter.status = query.status;
  }

  const [appointments, total] = await Promise.all([
    Appointment.find(filter)
      .populate('patientId', 'dni firstName lastName phone')
      .populate('practitionerId', 'licenseNumber firstName lastName specialties')
      .sort({ date: 1, startTime: 1 })
      .skip(skip)
      .limit(limit),
    Appointment.countDocuments(filter)
  ]);

  return {
    appointments,
    page,
    limit,
    total,
    totalPages: Math.ceil(total / limit)
  };
};

/**
 * Cancels a medical appointment (Patient, Practitioner, or Admin)
 *
 * @param {string} appointmentId - ID of the appointment to cancel
 * @param {Object} currentUser - Authenticated session user
 * @param {string} [cancellationReason] - Optional cancellation reason
 * @returns {Promise<Object>} Cancelled appointment
 */
export const cancelAppointment = async (appointmentId, currentUser, cancellationReason) => {
  const appointment = await Appointment.findById(appointmentId);
  if (!appointment) {
    throw new ApiError(404, 'Medical appointment not found');
  }

  // IDOR protection: patients and practitioners can only cancel their own appointments
  if (currentUser.role === ROLES.PATIENT) {
    if (
      !currentUser.patientId ||
      appointment.patientId.toString() !== currentUser.patientId.toString()
    ) {
      throw new ApiError(
        403,
        'Forbidden access: you cannot cancel an appointment belonging to another patient'
      );
    }
  } else if (currentUser.role === ROLES.PRACTITIONER) {
    let practitionerId =
      currentUser.profileId && mongoose.Types.ObjectId.isValid(currentUser.profileId)
        ? currentUser.profileId
        : null;

    if (!practitionerId) {
      const userId = currentUser.id || currentUser._id;
      if (userId && mongoose.Types.ObjectId.isValid(userId)) {
        const practitioner = await Practitioner.findOne({ userId }).select('_id');
        practitionerId = practitioner?._id || null;
      }
    }

    if (!practitionerId || appointment.practitionerId.toString() !== practitionerId.toString()) {
      throw new ApiError(
        403,
        'Forbidden access: you cannot cancel an appointment belonging to another practitioner'
      );
    }
  } else if (currentUser.role !== ROLES.ADMIN) {
    throw new ApiError(403, 'Forbidden access: unauthorized role to cancel appointments');
  }

  if (appointment.status === APPOINTMENT_STATUS.CANCELLED) {
    throw new ApiError(400, 'Medical appointment is already cancelled');
  }

  if (appointment.status === APPOINTMENT_STATUS.ATTENDED) {
    throw new ApiError(400, 'Cannot cancel an appointment that has already been attended');
  }

  appointment.status = APPOINTMENT_STATUS.CANCELLED;
  if (cancellationReason) {
    appointment.cancellationReason = cancellationReason;
  }

  await appointment.save();

  return appointment;
};

/**
 * Global operational appointment query for administrative grids and calendars
 *
 * @param {Object} query - Filters for date, practitioner, patient, status, and pagination
 * @returns {Promise<Object>} { appointments, page, limit, total, totalPages }
 */
export const getAllAppointments = async (query = {}) => {
  const page = parseInt(query.page, 10) || 1;
  const limit = parseInt(query.limit, 10) || 10;
  const skip = (page - 1) * limit;

  const filter = {};

  if (query.date) {
    filter.date = parseNormalizedDate(query.date);
  }
  if (query.practitionerId) {
    filter.practitionerId = query.practitionerId;
  }
  if (query.patientId) {
    filter.patientId = query.patientId;
  }
  if (query.status) {
    filter.status = query.status;
  }

  const [appointments, total] = await Promise.all([
    Appointment.find(filter)
      .populate('patientId', 'firstName lastName dni phone')
      .populate('practitionerId', 'firstName lastName licenseNumber specialties')
      .sort({ date: 1, startTime: 1 })
      .skip(skip)
      .limit(limit),
    Appointment.countDocuments(filter)
  ]);

  return {
    appointments,
    page,
    limit,
    total,
    totalPages: Math.ceil(total / limit)
  };
};

/**
 * Administrative rescheduling or modification of an appointment
 *
 * @param {string} appointmentId - Appointment ID
 * @param {Object} updateData - Fields to update
 * @returns {Promise<Object>} Updated appointment
 */
export const updateAppointment = async (appointmentId, updateData) => {
  const appointment = await Appointment.findById(appointmentId);
  if (!appointment) {
    throw new ApiError(404, 'Medical appointment not found');
  }

  if (updateData.practitionerId) {
    const practitioner = await Practitioner.findById(updateData.practitionerId);
    if (!practitioner) throw new ApiError(404, 'Healthcare practitioner not found');
    if (!practitioner.isActive) throw new ApiError(400, 'Healthcare practitioner is inactive');
    appointment.practitionerId = practitioner._id;
  }

  if (updateData.date) {
    appointment.date = parseNormalizedDate(updateData.date);
  }
  if (updateData.startTime) {
    appointment.startTime = updateData.startTime;
  }
  if (updateData.endTime) {
    appointment.endTime = updateData.endTime;
  }
  if (updateData.office) {
    appointment.office = updateData.office;
  }
  if (updateData.specialty) {
    appointment.specialty = updateData.specialty;
  }
  if (updateData.status) {
    appointment.status = updateData.status;
  }

  try {
    await appointment.save();
    return appointment;
  } catch (error) {
    if (error.code === 11000) {
      throw new ApiError(409, 'The new selected slot is already occupied by another appointment');
    }
    throw error;
  }
};
