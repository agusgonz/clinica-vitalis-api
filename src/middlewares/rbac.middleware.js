import { ApiError } from '../utils/apiError.js';
import { ROLES } from '../constants/roles.js';

const MUTATION_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'];

/**
 * Role-based access control (RBAC) authorization middleware
 * @param  {...string} allowedRoles - List of allowed roles ('patient', 'admin', 'practitioner')
 */
export const authorizeRoles = (...allowedRoles) => {
  return (req, res, next) => {
    if (!req.user) {
      return next(new ApiError(401, 'User not authenticated'));
    }

    if (!allowedRoles.includes(req.user.role)) {
      return next(
        new ApiError(403, `Forbidden access: required roles [${allowedRoles.join(', ')}]`)
      );
    }

    next();
  };
};

/**
 * Middleware that strictly prohibits any mutation request (POST, PUT, PATCH, DELETE)
 * on Electronic Health Record (EHR) routes for users with 'patient' or 'admin' role
 */
export const forbidClinicalMutation = (req, res, next) => {
  if (MUTATION_METHODS.includes(req.method.toUpperCase())) {
    if (!req.user) {
      return next(new ApiError(401, 'User not authenticated'));
    }

    if (req.user.role !== ROLES.PRACTITIONER) {
      return next(
        new ApiError(
          403,
          'Forbidden access: patient and admin roles are not allowed to mutate medical records'
        )
      );
    }
  }

  next();
};
