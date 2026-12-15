import { z } from 'zod';
import { FCM_DEVICE_TYPES } from '../auth/user.model.js';

/**
 * Validation schema for registering or refreshing an FCM device token:
 * POST /api/v1/notifications/fcm-token
 */
export const registerFcmTokenSchema = z.object({
  body: z.object({
    token: z
      .string({ required_error: 'FCM token is required' })
      .trim()
      .min(10, 'FCM token must be at least 10 characters long')
      .max(4096, 'FCM token cannot exceed 4096 characters'),
    device: z
      .enum(FCM_DEVICE_TYPES, {
        errorMap: () => ({ message: 'Device must be: android, ios, web or unknown' })
      })
      .optional()
      .default('unknown')
  })
});

/**
 * Validation schema for unregistering an FCM device token:
 * DELETE /api/v1/notifications/fcm-token
 */
export const unregisterFcmTokenSchema = z.object({
  body: z.object({
    token: z
      .string({ required_error: 'FCM token is required' })
      .trim()
      .min(1, 'FCM token is required')
      .max(4096, 'FCM token cannot exceed 4096 characters')
  })
});
