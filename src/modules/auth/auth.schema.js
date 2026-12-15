import { z } from 'zod';
import { GENDERS_LIST } from '../../constants/genders.js';

export const registerSchema = z.object({
  body: z.object({
    email: z
      .string({ required_error: 'Email is required' })
      .email('Invalid email format')
      .toLowerCase()
      .trim(),
    password: z
      .string({ required_error: 'Password is required' })
      .min(8, 'Password must be at least 8 characters long'),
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
    phone: z.string().optional(),
    address: z.string().optional()
  })
});

export const loginSchema = z.object({
  body: z.object({
    email: z
      .string({ required_error: 'Email is required' })
      .email('Invalid email format')
      .toLowerCase()
      .trim(),
    password: z.string({ required_error: 'Password is required' }).min(1, 'Password is required')
  })
});

export const refreshSchema = z.object({
  body: z.object({
    refreshToken: z
      .string({ required_error: 'Refresh token is required' })
      .min(1, 'Refresh token is required')
  })
});

export const logoutSchema = z.object({
  body: z.preprocess(
    (val) => (val === undefined || val === null ? {} : val),
    z.object({
      refreshToken: z.string().trim().min(1, 'Refresh token cannot be empty').optional(),
      fcmToken: z
        .string()
        .trim()
        .min(1, 'FCM token cannot be empty')
        .max(4096, 'FCM token cannot exceed 4096 characters')
        .optional()
    })
  )
});
