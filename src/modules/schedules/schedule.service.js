import { Schedule } from './schedule.model.js';
import { Practitioner } from '../practitioners/practitioner.model.js';
import { Appointment } from '../appointments/appointment.model.js';
import { ApiError } from '../../utils/apiError.js';
import { timeToMinutes, minutesToTime } from './schedule.schema.js';
import { APPOINTMENT_STATUS } from '../../constants/appointmentStatus.js';

/**
 * Checks if two time intervals overlap
 * Condition: startA < endB && endA > startB
 */
const areIntervalsOverlapping = (startA, endA, startB, endB) => {
  return startA < endB && endA > startB;
};

/**
 * Configures one or more availability time blocks for a healthcare practitioner.
 * Validates practitioner existence and prevents office and schedule conflicts.
 *
 * @param {string} practitionerId - Practitioner MongoDB ObjectId
 * @param {Object|Array} scheduleData - Single block or array of schedule blocks
 * @returns {Promise<Object|Array>} Persisted schedules
 */
export const createSchedule = async (practitionerId, scheduleData) => {
  const practitioner = await Practitioner.findById(practitionerId);
  if (!practitioner) {
    throw new ApiError(404, 'Healthcare practitioner not found');
  }

  if (!practitioner.isActive) {
    throw new ApiError(400, 'Cannot configure availability for an inactive practitioner');
  }

  const items = Array.isArray(scheduleData) ? scheduleData : [scheduleData];

  // 1. Validate internal overlaps when multiple blocks are submitted in the same request
  for (let i = 0; i < items.length; i++) {
    const itemA = items[i];
    const startA = timeToMinutes(itemA.startTime);
    const endA = timeToMinutes(itemA.endTime);

    for (let j = i + 1; j < items.length; j++) {
      const itemB = items[j];
      if (itemA.dayOfWeek === itemB.dayOfWeek) {
        const startB = timeToMinutes(itemB.startTime);
        const endB = timeToMinutes(itemB.endTime);

        if (areIntervalsOverlapping(startA, endA, startB, endB)) {
          throw new ApiError(
            400,
            `Request conflict: submitted time slots for day ${itemA.dayOfWeek} overlap`
          );
        }
      }
    }
  }

  // 2. Validate conflicts against the database for each time block
  for (const item of items) {
    const itemStart = timeToMinutes(item.startTime);
    const itemEnd = timeToMinutes(item.endTime);

    // Conflict A: Practitioner already has an overlapping schedule block on the same day
    const existingDoctorSchedules = await Schedule.find({
      practitionerId,
      dayOfWeek: item.dayOfWeek,
      isActive: true
    });

    for (const existing of existingDoctorSchedules) {
      const existingStart = timeToMinutes(existing.startTime);
      const existingEnd = timeToMinutes(existing.endTime);

      if (areIntervalsOverlapping(itemStart, itemEnd, existingStart, existingEnd)) {
        throw new ApiError(
          409,
          `The practitioner already has an overlapping time slot (${existing.startTime} - ${existing.endTime}) for the selected day`
        );
      }
    }

    // Conflict B: Office is already occupied in that time range by another practitioner
    const existingRoomSchedules = await Schedule.find({
      dayOfWeek: item.dayOfWeek,
      office: new RegExp(`^${item.office.trim()}$`, 'i'),
      isActive: true
    });

    for (const existing of existingRoomSchedules) {
      const existingStart = timeToMinutes(existing.startTime);
      const existingEnd = timeToMinutes(existing.endTime);

      if (areIntervalsOverlapping(itemStart, itemEnd, existingStart, existingEnd)) {
        throw new ApiError(
          409,
          `The office "${item.office}" is already occupied in that time slot (${existing.startTime} - ${existing.endTime}) by another practitioner`
        );
      }
    }
  }

  // 3. Persist schedules in the database
  const docsToInsert = items.map((item) => ({
    ...item,
    practitionerId
  }));

  const createdSchedules = await Schedule.insertMany(docsToInsert);
  return Array.isArray(scheduleData) ? createdSchedules : createdSchedules[0];
};

/**
 * Computes and generates available appointment slots for a practitioner on a specific date,
 * excluding slots already occupied by confirmed or booked appointments.
 *
 * @param {Object} params - Query parameters
 * @param {string} params.practitionerId - Practitioner MongoDB ObjectId
 * @param {string} params.date - Date in YYYY-MM-DD format
 * @param {string} [params.office] - Optional office filter
 * @param {string} [params.specialty] - Optional specialty filter
 * @returns {Promise<Array>} List of available open slots
 */
export const getAvailableSlots = async ({ practitionerId, date, office, specialty }) => {
  const practitioner = await Practitioner.findById(practitionerId);
  if (!practitioner) {
    throw new ApiError(404, 'Healthcare practitioner not found');
  }

  if (!practitioner.isActive) {
    throw new ApiError(400, 'Healthcare practitioner is inactive');
  }

  if (specialty && !practitioner.specialties.includes(specialty)) {
    return [];
  }

  // Parse date in UTC to align day-of-week and bounds with normalized appointment dates
  const [year, month, day] = date.split('-').map(Number);
  const startOfDay = new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0));
  const endOfDay = new Date(Date.UTC(year, month - 1, day, 23, 59, 59, 999));
  const dayOfWeek = startOfDay.getUTCDay();

  // Query configured schedule blocks for that day of the week
  const query = {
    practitionerId,
    dayOfWeek,
    isActive: true
  };

  if (office) {
    query.office = new RegExp(`^${office.trim()}$`, 'i');
  }

  const schedules = await Schedule.find(query).sort({ startTime: 1 });
  if (!schedules || schedules.length === 0) {
    return [];
  }

  // Find already booked or attended appointments for this practitioner on the requested UTC date
  const bookedAppointments = await Appointment.find({
    practitionerId,
    date: { $gte: startOfDay, $lte: endOfDay },
    status: { $ne: APPOINTMENT_STATUS.CANCELLED }
  });

  const availableSlots = [];

  // Split each schedule block into slots of the configured duration
  for (const schedule of schedules) {
    const duration = schedule.slotDurationMinutes || 30;
    const startMin = timeToMinutes(schedule.startTime);
    const endMin = timeToMinutes(schedule.endTime);

    let current = startMin;
    while (current + duration <= endMin) {
      const slotStart = minutesToTime(current);
      const slotEnd = minutesToTime(current + duration);

      // Check whether this slot overlaps with any existing appointment
      const isBooked = bookedAppointments.some((appointment) => {
        const apptStart = timeToMinutes(appointment.startTime);
        const apptEnd = timeToMinutes(appointment.endTime);
        return areIntervalsOverlapping(current, current + duration, apptStart, apptEnd);
      });

      if (!isBooked) {
        availableSlots.push({
          practitionerId,
          date,
          dayOfWeek,
          startTime: slotStart,
          endTime: slotEnd,
          durationMinutes: duration,
          office: schedule.office,
          available: true
        });
      }

      current += duration;
    }
  }

  return availableSlots;
};

/**
 * Retrieves all active schedules configured for a practitioner
 *
 * @param {string} practitionerId - Practitioner MongoDB ObjectId
 * @returns {Promise<Array>} List of configured schedules
 */
export const getSchedulesByPractitionerId = async (practitionerId) => {
  const practitioner = await Practitioner.findById(practitionerId);
  if (!practitioner) {
    throw new ApiError(404, 'Healthcare practitioner not found');
  }

  return Schedule.find({ practitionerId, isActive: true }).sort({ dayOfWeek: 1, startTime: 1 });
};

/**
 * Deactivates (soft delete) an existing schedule block
 *
 * @param {string} scheduleId - Schedule MongoDB ObjectId
 * @returns {Promise<Object>} Updated schedule
 */
export const deleteSchedule = async (scheduleId) => {
  const schedule = await Schedule.findById(scheduleId);
  if (!schedule) {
    throw new ApiError(404, 'Schedule not found');
  }

  schedule.isActive = false;
  await schedule.save();
  return schedule;
};
