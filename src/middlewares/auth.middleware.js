import { ApiError } from '../utils/apiError.js';
import { verifyAccessToken } from '../utils/jwt.js';
import { ROLES } from '../constants/roles.js';

/**
 * Middleware that validates the Bearer JWT Access Token in HTTP headers
 */
export const authenticate = (req, res, next) => {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return next(new ApiError(401, 'Authentication token not provided'));
  }

  const token = authHeader.split(' ')[1];

  try {
    const decoded = verifyAccessToken(token);

    // Attach authenticated user data to the request
    req.user = {
      id: decoded.sub,
      email: decoded.email,
      role: decoded.role,
      profileId: decoded.profileId || null,
      patientId: decoded.role === ROLES.PATIENT ? decoded.profileId : null
    };

    next();
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      return next(new ApiError(401, 'Access token has expired'));
    }
    return next(new ApiError(401, 'Invalid access token'));
  }
};
