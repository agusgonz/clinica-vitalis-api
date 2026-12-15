import { Router } from 'express';
import * as appointmentController from './appointment.controller.js';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { authorizeRoles } from '../../middlewares/rbac.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { ROLES } from '../../constants/roles.js';
import {
  createAppointmentSchema,
  listMyAppointmentsSchema,
  cancelAppointmentSchema,
  listAppointmentsAdminSchema,
  updateAppointmentSchema
} from './appointment.schema.js';

const router = Router();

// All appointment routes require authentication
router.use(authenticate);

// POST /api/v1/appointments - Atomic appointment booking (Patient, Admin)
router.post(
  '/',
  authorizeRoles(ROLES.PATIENT, ROLES.ADMIN),
  validate(createAppointmentSchema),
  appointmentController.create
);

// GET /api/v1/appointments/my - Retrieve personal appointments for the authenticated patient (Patient only)
router.get(
  '/my',
  authorizeRoles(ROLES.PATIENT),
  validate(listMyAppointmentsSchema),
  appointmentController.getMyAppointments
);

// PATCH /api/v1/appointments/:id/cancel - Cancel medical appointment (Patient, Practitioner, Admin)
router.patch(
  '/:id/cancel',
  authorizeRoles(ROLES.PATIENT, ROLES.PRACTITIONER, ROLES.ADMIN),
  validate(cancelAppointmentSchema),
  appointmentController.cancel
);

// GET /api/v1/appointments - Global operational appointment grid (Admin only)
router.get(
  '/',
  authorizeRoles(ROLES.ADMIN),
  validate(listAppointmentsAdminSchema),
  appointmentController.getAll
);

// PATCH /api/v1/appointments/:id - Administrative appointment rescheduling (Admin only)
router.patch(
  '/:id',
  authorizeRoles(ROLES.ADMIN),
  validate(updateAppointmentSchema),
  appointmentController.update
);

export default router;
