import { ApiResponse } from '../../utils/apiResponse.js';
import * as notificationService from './notification.service.js';

export const registerFcmToken = async (req, res, next) => {
  try {
    const result = await notificationService.registerFcmToken(req.user.id, req.body);
    return ApiResponse.success(res, result, 'FCM device token registered successfully');
  } catch (error) {
    next(error);
  }
};

export const unregisterFcmToken = async (req, res, next) => {
  try {
    const result = await notificationService.unregisterFcmToken(req.user.id, req.body.token);
    return ApiResponse.success(res, result, 'FCM device token unregistered successfully');
  } catch (error) {
    next(error);
  }
};
