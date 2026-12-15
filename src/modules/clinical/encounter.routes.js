import { Router } from 'express';
import * as encounterController from './encounter.controller.js';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { authorizeRoles, forbidClinicalMutation } from '../../middlewares/rbac.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { ROLES } from '../../constants/roles.js';
import {
  createEncounterSchema,
  listEncountersSchema,
  addVitalsSchema,
  addSoapSchema
} from './encounter.schema.js';

const router = Router();

// All clinical encounter routes require authentication and forbid mutations for patient/admin
router.use(authenticate);
router.use(forbidClinicalMutation);

// POST /api/v1/encounters - Create clinical encounter and transition appointment to 'attended' (Practitioner only)
router.post(
  '/',
  authorizeRoles(ROLES.PRACTITIONER),
  validate(createEncounterSchema),
  encounterController.create
);

// GET /api/v1/encounters - List clinical encounters filtered by patient or date (Practitioner only)
router.get(
  '/',
  authorizeRoles(ROLES.PRACTITIONER),
  validate(listEncountersSchema),
  encounterController.getAll
);

// POST /api/v1/encounters/:id/vitals - Record vital signs with physiological validation (Practitioner only)
router.post(
  '/:id/vitals',
  authorizeRoles(ROLES.PRACTITIONER),
  validate(addVitalsSchema),
  encounterController.addVitals
);

// POST /api/v1/encounters/:id/soap - Record structured SOAP clinical progress note (Practitioner only)
router.post(
  '/:id/soap',
  authorizeRoles(ROLES.PRACTITIONER),
  validate(addSoapSchema),
  encounterController.addSoap
);

export default router;
