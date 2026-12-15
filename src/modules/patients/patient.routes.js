import { Router } from 'express';
import * as patientController from './patient.controller.js';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { authorizeRoles, forbidClinicalMutation } from '../../middlewares/rbac.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { ApiError } from '../../utils/apiError.js';
import { ROLES } from '../../constants/roles.js';
import {
  createPatientSchema,
  updatePatientSchema,
  getPatientByIdSchema,
  listPatientsSchema
} from './patient.schema.js';
import * as encounterController from '../clinical/encounter.controller.js';
import {
  createMedicalProblemSchema,
  listMedicalProblemsSchema
} from '../clinical/encounter.schema.js';

const router = Router();

// All patient routes require authentication
router.use(authenticate);

// POST /api/v1/patients - Manual registry onboarding (Admin only)
router.post(
  '/',
  authorizeRoles(ROLES.ADMIN),
  validate(createPatientSchema),
  patientController.create
);

// GET /api/v1/patients/me/medical-history - Read-only personal medical history viewer (Patient only)
router.get(
  '/me/medical-history',
  authorizeRoles(ROLES.PATIENT),
  encounterController.getMyMedicalHistory
);

// Strictly forbid any mutation attempt on the medical history viewer
router.all('/me/medical-history', (req, res, next) => {
  next(
    new ApiError(
      403,
      'Forbidden access: patient medical history is strictly read-only and does not allow mutations'
    )
  );
});

// GET /api/v1/patients - Search and paginated patient list (Admin and Practitioner)
router.get(
  '/',
  authorizeRoles(ROLES.ADMIN, ROLES.PRACTITIONER),
  validate(listPatientsSchema),
  patientController.getAll
);

// GET /api/v1/patients/:id - Get individual patient record (Admin and Practitioner)
router.get(
  '/:id',
  authorizeRoles(ROLES.ADMIN, ROLES.PRACTITIONER),
  validate(getPatientByIdSchema),
  patientController.getById
);

// PUT /api/v1/patients/:id - Update patient demographics and contact info (Admin only)
router.put(
  '/:id',
  authorizeRoles(ROLES.ADMIN),
  validate(updatePatientSchema),
  patientController.update
);

// Cross-cutting protection: forbid diagnosis mutations for patient and admin roles
router.use('/:id/medical-problems', forbidClinicalMutation);

// POST /api/v1/patients/:id/medical-problems - Register and categorize diagnoses (Practitioner only)
router.post(
  '/:id/medical-problems',
  authorizeRoles(ROLES.PRACTITIONER),
  validate(createMedicalProblemSchema),
  encounterController.createMedicalProblem
);

// GET /api/v1/patients/:id/medical-problems - Historical list of diagnoses (Practitioner and owning Patient)
router.get(
  '/:id/medical-problems',
  authorizeRoles(ROLES.PRACTITIONER, ROLES.PATIENT),
  validate(listMedicalProblemsSchema),
  encounterController.getMedicalProblems
);

export default router;
