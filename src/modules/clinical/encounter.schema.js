import { z } from 'zod';
import { PROBLEM_CATEGORIES_LIST } from '../../constants/problemCategories.js';

const objectIdRegex = /^[0-9a-fA-F]{24}$/;
const dateRegex = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Validation schema for creating a clinical encounter: POST /api/v1/encounters
 */
export const createEncounterSchema = z.object({
  body: z.object({
    appointmentId: z.string().regex(objectIdRegex, 'Invalid appointment ID').optional(),
    patientId: z
      .string({ required_error: 'Patient ID is required' })
      .regex(objectIdRegex, 'Invalid patient ID'),
    practitionerId: z.string().regex(objectIdRegex, 'Invalid practitioner ID').optional(),
    reasonForVisit: z
      .string({ required_error: 'Reason for visit is required' })
      .trim()
      .min(3, 'Reason for visit must be at least 3 characters long')
      .max(500, 'Reason for visit cannot exceed 500 characters')
  })
});

/**
 * Validation schema for listing clinical encounters: GET /api/v1/encounters
 */
export const listEncountersSchema = z.object({
  query: z.object({
    patientId: z.string().regex(objectIdRegex, 'Invalid patient ID').optional(),
    practitionerId: z.string().regex(objectIdRegex, 'Invalid practitioner ID').optional(),
    date: z.string().regex(dateRegex, 'Date format must be YYYY-MM-DD').optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(10)
  })
});

/**
 * Validation schema for recording vital signs: POST /api/v1/encounters/:id/vitals
 * Enforces strict physiological bounds for systolic BP, diastolic BP, weight, and temperature
 */
export const addVitalsSchema = z.object({
  params: z.object({
    id: z
      .string({ required_error: 'Encounter ID is required' })
      .regex(objectIdRegex, 'Invalid encounter ID')
  }),
  body: z
    .object({
      systolicBP: z
        .number({
          required_error: 'Systolic BP is required',
          invalid_type_error: 'Systolic BP must be a number'
        })
        .min(40, 'Systolic BP must be at least 40 mmHg')
        .max(300, 'Systolic BP cannot exceed 300 mmHg'),
      diastolicBP: z
        .number({
          required_error: 'Diastolic BP is required',
          invalid_type_error: 'Diastolic BP must be a number'
        })
        .min(20, 'Diastolic BP must be at least 20 mmHg')
        .max(200, 'Diastolic BP cannot exceed 200 mmHg'),
      weight: z
        .number({
          required_error: 'Weight is required',
          invalid_type_error: 'Weight must be a number'
        })
        .min(0.5, 'Weight must be at least 0.5 kg')
        .max(500, 'Weight cannot exceed 500 kg'),
      temperature: z
        .number({
          required_error: 'Temperature is required',
          invalid_type_error: 'Temperature must be a number'
        })
        .min(30, 'Temperature must be at least 30 °C')
        .max(45, 'Temperature cannot exceed 45 °C')
    })
    .refine((data) => data.systolicBP > data.diastolicBP, {
      message: 'Systolic BP must be greater than diastolic BP',
      path: ['systolicBP']
    })
});

/**
 * Validation schema for SOAP clinical progress notes: POST /api/v1/encounters/:id/soap
 */
export const addSoapSchema = z.object({
  params: z.object({
    id: z
      .string({ required_error: 'Encounter ID is required' })
      .regex(objectIdRegex, 'Invalid encounter ID')
  }),
  body: z.object({
    subjective: z
      .string({ required_error: 'Subjective (S) field is required' })
      .trim()
      .min(3, 'Subjective narrative must be at least 3 characters long')
      .max(2000, 'Subjective narrative cannot exceed 2000 characters'),
    objective: z
      .string({ required_error: 'Objective (O) field is required' })
      .trim()
      .min(3, 'Objective findings must be at least 3 characters long')
      .max(2000, 'Objective findings cannot exceed 2000 characters'),
    assessment: z
      .string({ required_error: 'Assessment (A) field is required' })
      .trim()
      .min(3, 'Diagnostic assessment must be at least 3 characters long')
      .max(2000, 'Diagnostic assessment cannot exceed 2000 characters'),
    plan: z
      .string({ required_error: 'Plan (P) field is required' })
      .trim()
      .min(3, 'Therapeutic plan must be at least 3 characters long')
      .max(2000, 'Therapeutic plan cannot exceed 2000 characters')
  })
});

/**
 * Validation schema for registering diagnoses/medical problems: POST /api/v1/patients/:id/medical-problems
 */
export const createMedicalProblemSchema = z.object({
  params: z.object({
    id: z
      .string({ required_error: 'Patient ID is required' })
      .regex(objectIdRegex, 'Invalid patient ID')
  }),
  body: z.object({
    practitionerId: z.string().regex(objectIdRegex, 'Invalid practitioner ID').optional(),
    encounterId: z.string().regex(objectIdRegex, 'Invalid encounter ID').optional(),
    title: z
      .string({ required_error: 'Medical problem title is required' })
      .trim()
      .min(3, 'Medical problem title must be at least 3 characters long')
      .max(300, 'Medical problem title cannot exceed 300 characters'),
    category: z.enum(PROBLEM_CATEGORIES_LIST, {
      errorMap: () => ({ message: 'Category must be: acute, chronic or history' })
    }),
    diagnosisDate: z
      .string()
      .refine((val) => !isNaN(Date.parse(val)), {
        message: 'Invalid diagnosis date format'
      })
      .optional(),
    isActive: z.boolean().optional()
  })
});

/**
 * Validation schema for listing a patient's medical problems: GET /api/v1/patients/:id/medical-problems
 */
export const listMedicalProblemsSchema = z.object({
  params: z.object({
    id: z
      .string({ required_error: 'Patient ID is required' })
      .regex(objectIdRegex, 'Invalid patient ID')
  }),
  query: z.object({
    category: z.enum(PROBLEM_CATEGORIES_LIST).optional(),
    isActive: z
      .enum(['true', 'false'])
      .transform((val) => val === 'true')
      .optional()
  })
});
