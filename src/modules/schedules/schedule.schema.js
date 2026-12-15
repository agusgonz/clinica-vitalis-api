import { z } from 'zod';

const objectIdRegex = /^[0-9a-fA-F]{24}$/;
const timeRegex = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Converts a time string in HH:mm format to minutes since midnight
 * @param {string} timeStr - Time in HH:mm format
 * @returns {number} Minutes elapsed in the day
 */
export const timeToMinutes = (timeStr) => {
  const [hours, minutes] = timeStr.split(':').map(Number);
  return hours * 60 + minutes;
};

/**
 * Converts minutes since midnight to HH:mm format
 * @param {number} totalMinutes - Minutes elapsed in the day
 * @returns {string} Time in HH:mm format
 */
export const minutesToTime = (totalMinutes) => {
  const hours = Math.floor(totalMinutes / 60)
    .toString()
    .padStart(2, '0');
  const minutes = (totalMinutes % 60).toString().padStart(2, '0');
  return `${hours}:${minutes}`;
};

/**
 * Base schema for an individual availability time slot range
 */
export const scheduleItemSchema = z
  .object({
    dayOfWeek: z.coerce
      .number({ required_error: 'Day of week is required' })
      .int({ message: 'Day of week must be an integer' })
      .min(0, 'Day of week must be between 0 (Sunday) and 6 (Saturday)')
      .max(6, 'Day of week must be between 0 (Sunday) and 6 (Saturday)'),
    startTime: z
      .string({ required_error: 'Start time is required' })
      .trim()
      .regex(timeRegex, 'Start time must be in HH:mm format (e.g. 08:00)'),
    endTime: z
      .string({ required_error: 'End time is required' })
      .trim()
      .regex(timeRegex, 'End time must be in HH:mm format (e.g. 13:00)'),
    slotDurationMinutes: z.coerce
      .number()
      .int({ message: 'Slot duration must be an integer' })
      .min(5, 'Minimum slot duration is 5 minutes')
      .max(240, 'Maximum slot duration is 240 minutes')
      .optional()
      .default(30),
    office: z.string({ required_error: 'Office is required' }).trim().min(1, 'Office is required'),
    isActive: z.boolean().optional().default(true)
  })
  .superRefine((data, ctx) => {
    const startMinutes = timeToMinutes(data.startTime);
    const endMinutes = timeToMinutes(data.endTime);
    const duration = data.slotDurationMinutes || 30;

    // Validate time consistency: startTime < endTime
    if (startMinutes >= endMinutes) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Start time must be before end time',
        path: ['endTime']
      });
      return;
    }

    // Validate minimum duration for the schedule block
    if (endMinutes - startMinutes < duration) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'The interval between startTime and endTime must be at least the slot duration',
        path: ['endTime']
      });
    }
  });

/**
 * Validation schema for POST /api/v1/practitioners/:id/availability
 */
export const createScheduleSchema = z.object({
  params: z.object({
    id: z
      .string({ required_error: 'Practitioner ID is required' })
      .regex(objectIdRegex, 'Invalid practitioner ID')
  }),
  body: z.union([
    scheduleItemSchema,
    z.array(scheduleItemSchema).min(1, 'At least one schedule time slot must be included')
  ])
});

/**
 * Validation schema for GET /api/v1/availability
 */
export const getAvailabilitySchema = z.object({
  query: z.object({
    practitionerId: z
      .string({ required_error: 'Practitioner ID is required' })
      .regex(objectIdRegex, 'Invalid practitioner ID'),
    date: z
      .string({ required_error: 'Date is required' })
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format (e.g. 2026-11-02)'),
    office: z.string().trim().optional(),
    specialty: z.string().trim().optional()
  })
});

/**
 * Validation schema for GET /api/v1/practitioners/:id/availability
 */
export const getPractitionerAvailabilitySchema = z.object({
  params: z.object({
    id: z
      .string({ required_error: 'Practitioner ID is required' })
      .regex(objectIdRegex, 'Invalid practitioner ID')
  }),
  query: z.object({
    date: z
      .string({ required_error: 'Date is required' })
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format (e.g. 2026-11-02)'),
    office: z.string().trim().optional(),
    specialty: z.string().trim().optional()
  })
});
