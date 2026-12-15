import { ApiResponse } from '../../utils/apiResponse.js';
import * as patientService from './patient.service.js';

export const create = async (req, res, next) => {
  try {
    const patient = await patientService.createPatient(req.body);
    return ApiResponse.created(res, patient, 'Patient registered successfully');
  } catch (error) {
    next(error);
  }
};

export const getAll = async (req, res, next) => {
  try {
    const result = await patientService.getPatients(req.query);
    return ApiResponse.success(res, result.patients, 'Patient list retrieved successfully', 200, {
      page: result.page,
      limit: result.limit,
      total: result.total,
      totalPages: result.totalPages
    });
  } catch (error) {
    next(error);
  }
};

export const getById = async (req, res, next) => {
  try {
    const patient = await patientService.getPatientById(req.params.id);
    return ApiResponse.success(res, patient, 'Patient record retrieved successfully');
  } catch (error) {
    next(error);
  }
};

export const update = async (req, res, next) => {
  try {
    const patient = await patientService.updatePatient(req.params.id, req.body);
    return ApiResponse.success(res, patient, 'Patient updated successfully');
  } catch (error) {
    next(error);
  }
};
