import { z } from 'zod';
import { APPOINTMENT_STATUS_LIST } from '../../constants/appointmentStatus.js';

const objectIdRegex = /^[0-9a-fA-F]{24}$/;
const licenseRegex = /^[a-zA-Z0-9\-\s]{3,20}$/;
const dateRegex = /^\d{4}-\d{2}-\d{2}$/;

const isValidCalendarDate = (dateStr) => {
  const [year, month, day] = dateStr.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
};

export const createPractitionerSchema = z.object({
  body: z.object({
    email: z
      .string({ required_error: 'Practitioner email is required' })
      .email('Invalid email format')
      .toLowerCase()
      .trim(),
    password: z
      .string({ required_error: 'Initial password is required' })
      .min(8, 'Password must be at least 8 characters long'),
    licenseNumber: z
      .string({ required_error: 'Medical license number is required' })
      .trim()
      .regex(licenseRegex, 'License number must be alphanumeric and between 3 and 20 characters'),
    firstName: z
      .string({ required_error: 'First name is required' })
      .trim()
      .min(2, 'First name must be at least 2 characters long'),
    lastName: z
      .string({ required_error: 'Last name is required' })
      .trim()
      .min(2, 'Last name must be at least 2 characters long'),
    specialties: z
      .array(z.string().trim().min(2, 'Each specialty must be at least 2 characters long'), {
        required_error: 'At least one medical specialty must be specified'
      })
      .min(1, 'At least one medical specialty must be specified'),
    isActive: z.boolean().optional().default(true)
  })
});

export const updatePractitionerSchema = z.object({
  params: z.object({
    id: z
      .string({ required_error: 'Practitioner ID is required' })
      .regex(objectIdRegex, 'Invalid practitioner ID')
  }),
  body: z
    .object({
      licenseNumber: z
        .string()
        .trim()
        .regex(licenseRegex, 'License number must be alphanumeric and between 3 and 20 characters')
        .optional(),
      firstName: z
        .string()
        .trim()
        .min(2, 'First name must be at least 2 characters long')
        .optional(),
      lastName: z.string().trim().min(2, 'Last name must be at least 2 characters long').optional(),
      specialties: z
        .array(z.string().trim().min(2))
        .min(1, 'If specialties are specified, at least one must be included')
        .optional(),
      isActive: z.boolean().optional()
    })
    .refine((data) => Object.keys(data).length > 0, {
      message: 'At least one field must be provided for update'
    })
});

export const getPractitionerByIdSchema = z.object({
  params: z.object({
    id: z
      .string({ required_error: 'Practitioner ID is required' })
      .regex(objectIdRegex, 'Invalid practitioner ID')
  })
});

export const listPractitionersSchema = z.object({
  query: z.object({
    specialty: z.string().trim().optional(),
    search: z.string().trim().optional(),
    isActive: z
      .string()
      .transform((val) => val === 'true')
      .optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(10)
  })
});

export const listPractitionerAppointmentsSchema = z.object({
  query: z
    .object({
      date: z
        .string()
        .regex(dateRegex, 'Date must be in YYYY-MM-DD format')
        .refine(isValidCalendarDate, 'Invalid calendar date')
        .optional(),
      from: z
        .string()
        .regex(dateRegex, 'From date must be in YYYY-MM-DD format')
        .refine(isValidCalendarDate, 'Invalid calendar date')
        .optional(),
      to: z
        .string()
        .regex(dateRegex, 'To date must be in YYYY-MM-DD format')
        .refine(isValidCalendarDate, 'Invalid calendar date')
        .optional(),
      status: z.enum(APPOINTMENT_STATUS_LIST).optional(),
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(50)
    })
    .refine(
      (data) => {
        if (data.from && data.to) {
          return data.from <= data.to;
        }
        return true;
      },
      {
        message: 'From date must be less than or equal to To date',
        path: ['to']
      }
    )
});
