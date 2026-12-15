import { z } from 'zod';
import { GENDERS_LIST } from '../../constants/genders.js';

const objectIdRegex = /^[0-9a-fA-F]{24}$/;

export const createPatientSchema = z.object({
  body: z.object({
    dni: z
      .string({ required_error: 'DNI is required' })
      .trim()
      .regex(/^\d{7,10}$/, 'DNI must contain between 7 and 10 digits'),
    firstName: z
      .string({ required_error: 'First name is required' })
      .trim()
      .min(2, 'First name must be at least 2 characters long'),
    lastName: z
      .string({ required_error: 'Last name is required' })
      .trim()
      .min(2, 'Last name must be at least 2 characters long'),
    birthDate: z
      .string({ required_error: 'Birth date is required' })
      .refine((val) => !isNaN(Date.parse(val)), {
        message: 'Invalid birth date (YYYY-MM-DD format)'
      }),
    gender: z.enum(GENDERS_LIST, {
      required_error: 'Gender is required'
    }),
    phone: z.string().trim().optional().default(''),
    address: z.string().trim().optional().default('')
  })
});

export const updatePatientSchema = z.object({
  params: z.object({
    id: z
      .string({ required_error: 'Patient ID is required' })
      .regex(objectIdRegex, 'Invalid patient ID')
  }),
  body: z
    .object({
      firstName: z
        .string()
        .trim()
        .min(2, 'First name must be at least 2 characters long')
        .optional(),
      lastName: z.string().trim().min(2, 'Last name must be at least 2 characters long').optional(),
      birthDate: z
        .string()
        .refine((val) => !isNaN(Date.parse(val)), {
          message: 'Invalid birth date (YYYY-MM-DD format)'
        })
        .optional(),
      gender: z.enum(GENDERS_LIST).optional(),
      phone: z.string().trim().optional(),
      address: z.string().trim().optional()
    })
    .refine((data) => Object.keys(data).length > 0, {
      message: 'At least one field must be provided for update'
    })
});

export const getPatientByIdSchema = z.object({
  params: z.object({
    id: z
      .string({ required_error: 'Patient ID is required' })
      .regex(objectIdRegex, 'Invalid patient ID')
  })
});

export const listPatientsSchema = z.object({
  query: z.object({
    search: z.string().trim().optional(),
    dni: z.string().trim().optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(10)
  })
});
