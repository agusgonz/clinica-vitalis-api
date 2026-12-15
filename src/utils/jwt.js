import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { config } from '../config/env.js';

/**
 * Signs a short-lived JWT Access Token (15-30m)
 * @param {Object} payload - { sub, role, profileId, email }
 * @returns {string} JWT token
 */
export const signAccessToken = (payload) => {
  return jwt.sign(payload, config.jwt.accessSecret, {
    expiresIn: config.jwt.accessExpiresIn
  });
};

/**
 * Signs a JWT Refresh Token
 * @param {Object} payload - { sub }
 * @returns {string} JWT token
 */
export const signRefreshToken = (payload) => {
  return jwt.sign(payload, config.jwt.refreshSecret, {
    expiresIn: config.jwt.refreshExpiresIn
  });
};

/**
 * Verifies a JWT Access Token
 * @param {string} token
 * @returns {Object} Decoded payload
 */
export const verifyAccessToken = (token) => {
  return jwt.verify(token, config.jwt.accessSecret);
};

/**
 * Verifies a JWT Refresh Token
 * @param {string} token
 * @returns {Object} Decoded payload
 */
export const verifyRefreshToken = (token) => {
  return jwt.verify(token, config.jwt.refreshSecret);
};

/**
 * Generates the complete Access Token and Refresh Token pair for a user
 * @param {Object} user - User document or data
 * @returns {Object} { accessToken, refreshToken, expiresIn }
 */
export const generateAuthTokens = (user) => {
  const accessPayload = {
    sub: user._id.toString(),
    email: user.email,
    role: user.role,
    profileId: user.profileId ? user.profileId.toString() : null
  };

  const refreshPayload = {
    sub: user._id.toString(),
    jti: crypto.randomUUID()
  };

  const accessToken = signAccessToken(accessPayload);
  const refreshToken = signRefreshToken(refreshPayload);

  return {
    accessToken,
    refreshToken,
    expiresIn: config.jwt.accessExpiresIn
  };
};
