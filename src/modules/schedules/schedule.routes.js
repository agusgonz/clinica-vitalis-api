import { Router } from 'express';
import * as scheduleController from './schedule.controller.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { getAvailabilitySchema } from './schedule.schema.js';

const router = Router();

// GET /api/v1/availability - Query available slots (Public / Authenticated)
router.get('/', validate(getAvailabilitySchema), scheduleController.getAvailability);

export default router;
