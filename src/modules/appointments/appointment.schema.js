import { z } from 'zod';
import { APPOINTMENT_STATUS_LIST } from '../../constants/appointmentStatus.js';

const objectIdRegex = /^[0-9a-fA-F]{24}$/;
const timeRegex = /^([01]\d|2[0-3]):[0-5]\d$/;
const dateRegex = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Converts a time string in HH:mm format to minutes since midnight
 */
const timeToMinutes = (timeStr) => {
  const [hours, minutes] = timeStr.split(':').map(Number);
  return hours * 60 + minutes;
};

/**
 * Validation schema for booking an appointment: POST /api/v1/appointments
 */
export const createAppointmentSchema = z.object({
  body: z
    .object({
      patientId: z.string().regex(objectIdRegex, 'Invalid patient ID').optional(), // Optional for patient role (injected from session), required for admin
      practitionerId: z
        .string({ required_error: 'Practitioner ID is required' })
        .regex(objectIdRegex, 'Invalid practitioner ID'),
      date: z
        .string({ required_error: 'Date is required' })
        .regex(dateRegex, 'Date must be in YYYY-MM-DD format (e.g. 2026-11-02)'),
      startTime: z
        .string({ required_error: 'Start time is required' })
        .trim()
        .regex(timeRegex, 'Start time must be in HH:mm format (e.g. 09:30)'),
      endTime: z
        .string({ required_error: 'End time is required' })
        .trim()
        .regex(timeRegex, 'End time must be in HH:mm format (e.g. 10:00)'),
      specialty: z.string().trim().optional(),
      office: z.string().trim().optional()
    })
    .refine((data) => timeToMinutes(data.startTime) < timeToMinutes(data.endTime), {
      message: 'Start time must be before end time',
      path: ['endTime']
    })
});

/**
 * Validation schema for retrieving the authenticated patient's appointments: GET /api/v1/appointments/my
 */
export const listMyAppointmentsSchema = z.object({
  query: z.object({
    status: z.enum(APPOINTMENT_STATUS_LIST).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(10)
  })
});

/**
 * Validation schema for cancelling an appointment: PATCH /api/v1/appointments/:id/cancel
 */
export const cancelAppointmentSchema = z.object({
  params: z.object({
    id: z
      .string({ required_error: 'Appointment ID is required' })
      .regex(objectIdRegex, 'Invalid appointment ID')
  }),
  body: z.preprocess(
    (val) => (val === undefined || val === null ? {} : val),
    z.object({
      cancellationReason: z
        .string()
        .trim()
        .max(500, 'Cancellation reason must be at most 500 characters')
        .optional()
    })
  )
});

/**
 * Validation schema for global administrative appointment listing: GET /api/v1/appointments
 */
export const listAppointmentsAdminSchema = z.object({
  query: z.object({
    date: z.string().regex(dateRegex, 'YYYY-MM-DD format').optional(),
    practitionerId: z.string().regex(objectIdRegex, 'Invalid practitioner ID').optional(),
    patientId: z.string().regex(objectIdRegex, 'Invalid patient ID').optional(),
    status: z.enum(APPOINTMENT_STATUS_LIST).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(10)
  })
});

/**
 * Validation schema for administrative appointment rescheduling/updating: PATCH /api/v1/appointments/:id
 */
export const updateAppointmentSchema = z.object({
  params: z.object({
    id: z
      .string({ required_error: 'Appointment ID is required' })
      .regex(objectIdRegex, 'Invalid appointment ID')
  }),
  body: z
    .object({
      practitionerId: z.string().regex(objectIdRegex, 'Invalid practitioner ID').optional(),
      date: z.string().regex(dateRegex, 'Date must be in YYYY-MM-DD format').optional(),
      startTime: z.string().trim().regex(timeRegex, 'HH:mm format').optional(),
      endTime: z.string().trim().regex(timeRegex, 'HH:mm format').optional(),
      office: z.string().trim().optional(),
      specialty: z.string().trim().optional(),
      status: z.enum(APPOINTMENT_STATUS_LIST).optional()
    })
    .refine((data) => Object.keys(data).length > 0, {
      message: 'At least one field must be provided for update'
    })
    .refine(
      (data) => {
        if (data.startTime && data.endTime) {
          return timeToMinutes(data.startTime) < timeToMinutes(data.endTime);
        }
        return true;
      },
      {
        message: 'Start time must be before end time',
        path: ['endTime']
      }
    )
});
