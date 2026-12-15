import { ApiResponse } from '../../utils/apiResponse.js';
import { verifyAccessToken } from '../../utils/jwt.js';
import * as authService from './auth.service.js';

export const register = async (req, res, next) => {
  try {
    const result = await authService.registerPatient(req.body);
    return ApiResponse.created(res, result, 'Patient registered successfully');
  } catch (error) {
    next(error);
  }
};

export const login = async (req, res, next) => {
  try {
    const result = await authService.login(req.body);
    return ApiResponse.success(res, result, 'Login successful');
  } catch (error) {
    next(error);
  }
};

export const refresh = async (req, res, next) => {
  try {
    const { refreshToken } = req.body;
    const tokens = await authService.refreshSession(refreshToken);
    return ApiResponse.success(res, tokens, 'Tokens refreshed successfully');
  } catch (error) {
    next(error);
  }
};

export const logout = async (req, res, next) => {
  try {
    const refreshToken = req.body?.refreshToken || req.headers['x-refresh-token'];
    const fcmToken = req.body?.fcmToken;

    let userId;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      try {
        const decoded = verifyAccessToken(authHeader.split(' ')[1]);
        userId = decoded.sub || decoded.id;
      } catch {
        // Ignore invalid or expired access tokens on logout; refreshToken may still identify the user
      }
    }

    await authService.logout(refreshToken, { fcmToken, userId });
    return ApiResponse.success(res, null, 'Logged out successfully');
  } catch (error) {
    next(error);
  }
};

export const getMe = async (req, res, next) => {
  try {
    const profile = await authService.getMe(req.user.id);
    return ApiResponse.success(res, profile, 'User profile retrieved successfully');
  } catch (error) {
    next(error);
  }
};
