import { Router } from 'express';
import * as notificationController from './notification.controller.js';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { registerFcmTokenSchema, unregisterFcmTokenSchema } from './notification.schema.js';

const router = Router();

// All notification token endpoints require authentication
router.use(authenticate);

// POST /api/v1/notifications/fcm-token - Register or refresh FCM device token
router.post(
  '/fcm-token',
  validate(registerFcmTokenSchema),
  notificationController.registerFcmToken
);

// DELETE /api/v1/notifications/fcm-token - Unregister FCM device token
router.delete(
  '/fcm-token',
  validate(unregisterFcmTokenSchema),
  notificationController.unregisterFcmToken
);

export default router;
