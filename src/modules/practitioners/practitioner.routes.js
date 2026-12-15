import { Router } from 'express';
import * as practitionerController from './practitioner.controller.js';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { authorizeRoles } from '../../middlewares/rbac.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { ROLES } from '../../constants/roles.js';
import {
  createPractitionerSchema,
  updatePractitionerSchema,
  getPractitionerByIdSchema,
  listPractitionersSchema,
  listPractitionerAppointmentsSchema
} from './practitioner.schema.js';
import * as scheduleController from '../schedules/schedule.controller.js';
import {
  createScheduleSchema,
  getPractitionerAvailabilitySchema
} from '../schedules/schedule.schema.js';

const router = Router();

// All routes require authentication
router.use(authenticate);

// POST /api/v1/practitioners - Register a new practitioner (Admin only)
router.post(
  '/',
  authorizeRoles(ROLES.ADMIN),
  validate(createPractitionerSchema),
  practitionerController.create
);

// GET /api/v1/practitioners - Practitioner catalog by specialty (Admin, Patient, Practitioner)
router.get(
  '/',
  authorizeRoles(ROLES.ADMIN, ROLES.PATIENT, ROLES.PRACTITIONER),
  validate(listPractitionersSchema),
  practitionerController.getAll
);

// GET /api/v1/practitioners/me/appointments - Retrieve own assigned appointments (Practitioner only)
router.get(
  '/me/appointments',
  authorizeRoles(ROLES.PRACTITIONER),
  validate(listPractitionerAppointmentsSchema),
  practitionerController.getMyAppointments
);

// GET /api/v1/practitioners/:id - Get practitioner profile (Admin, Patient, Practitioner)
router.get(
  '/:id',
  authorizeRoles(ROLES.ADMIN, ROLES.PATIENT, ROLES.PRACTITIONER),
  validate(getPractitionerByIdSchema),
  practitionerController.getById
);

// PUT /api/v1/practitioners/:id - Update license/specialty/status (Admin only)
router.put(
  '/:id',
  authorizeRoles(ROLES.ADMIN),
  validate(updatePractitionerSchema),
  practitionerController.update
);

// POST /api/v1/practitioners/:id/availability - Configure schedule availability (Admin only)
router.post(
  '/:id/availability',
  authorizeRoles(ROLES.ADMIN),
  validate(createScheduleSchema),
  scheduleController.create
);

// GET /api/v1/practitioners/:id/availability - Query available slots by practitioner
router.get(
  '/:id/availability',
  authorizeRoles(ROLES.ADMIN, ROLES.PATIENT, ROLES.PRACTITIONER),
  validate(getPractitionerAvailabilitySchema),
  scheduleController.getAvailability
);

export default router;
