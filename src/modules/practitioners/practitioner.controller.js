import { ApiResponse } from '../../utils/apiResponse.js';
import * as practitionerService from './practitioner.service.js';
import * as appointmentService from '../appointments/appointment.service.js';

export const create = async (req, res, next) => {
  try {
    const result = await practitionerService.createPractitioner(req.body);
    return ApiResponse.created(res, result, 'Healthcare practitioner registered successfully');
  } catch (error) {
    next(error);
  }
};

export const getAll = async (req, res, next) => {
  try {
    const result = await practitionerService.getPractitioners(req.query);
    return ApiResponse.success(
      res,
      result.practitioners,
      'Practitioners list retrieved successfully',
      200,
      {
        page: result.page,
        limit: result.limit,
        total: result.total,
        totalPages: result.totalPages
      }
    );
  } catch (error) {
    next(error);
  }
};

export const getById = async (req, res, next) => {
  try {
    const practitioner = await practitionerService.getPractitionerById(req.params.id);
    return ApiResponse.success(res, practitioner, 'Practitioner record retrieved successfully');
  } catch (error) {
    next(error);
  }
};

export const getMyAppointments = async (req, res, next) => {
  try {
    const result = await appointmentService.getPractitionerAppointments(req.user, req.query);
    return ApiResponse.success(
      res,
      result.appointments,
      'Practitioner appointments retrieved successfully',
      200,
      {
        page: result.page,
        limit: result.limit,
        total: result.total,
        totalPages: result.totalPages
      }
    );
  } catch (error) {
    next(error);
  }
};

export const update = async (req, res, next) => {
  try {
    const practitioner = await practitionerService.updatePractitioner(req.params.id, req.body);
    return ApiResponse.success(res, practitioner, 'Healthcare practitioner updated successfully');
  } catch (error) {
    next(error);
  }
};
