import { ApiResponse } from '../../utils/apiResponse.js';
import * as encounterService from './encounter.service.js';
import * as notificationService from '../notifications/notification.service.js';

export const create = async (req, res, next) => {
  try {
    const encounter = await encounterService.createEncounter(req.body, req.user);
    // Consultation just started: avoid premature push noise on encounter creation
    return ApiResponse.created(res, encounter, 'Clinical encounter recorded successfully');
  } catch (error) {
    next(error);
  }
};

export const getAll = async (req, res, next) => {
  try {
    const result = await encounterService.getEncounters(req.query);
    return ApiResponse.success(
      res,
      result.encounters,
      'Clinical encounters list retrieved successfully',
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

export const addVitals = async (req, res, next) => {
  try {
    const encounter = await encounterService.addVitalsToEncounter(
      req.params.id,
      req.body,
      req.user
    );
    // Intermediate clinical step: consolidated notification is dispatched on final milestones (SOAP / diagnosis)
    return ApiResponse.success(res, encounter, 'Vital signs recorded successfully');
  } catch (error) {
    next(error);
  }
};

export const addSoap = async (req, res, next) => {
  try {
    const encounter = await encounterService.addSoapToEncounter(req.params.id, req.body, req.user);
    notificationService.dispatchNotificationAsync(
      () => notificationService.notifySoapRecorded(encounter),
      'Clinical SOAP push notification failed'
    );
    return ApiResponse.success(res, encounter, 'SOAP progress note recorded successfully');
  } catch (error) {
    next(error);
  }
};

export const createMedicalProblem = async (req, res, next) => {
  try {
    const problem = await encounterService.createMedicalProblem(req.params.id, req.body, req.user);
    notificationService.dispatchNotificationAsync(
      () => notificationService.notifyMedicalProblemRecorded(problem),
      'Medical problem push notification failed'
    );
    return ApiResponse.created(res, problem, 'Medical problem recorded successfully');
  } catch (error) {
    next(error);
  }
};

export const getMedicalProblems = async (req, res, next) => {
  try {
    const problems = await encounterService.getMedicalProblemsByPatient(
      req.params.id,
      req.query,
      req.user
    );
    return ApiResponse.success(res, problems, 'Medical problems retrieved successfully');
  } catch (error) {
    next(error);
  }
};

export const getMyMedicalHistory = async (req, res, next) => {
  try {
    const history = await encounterService.getMyMedicalHistory(req.user);
    return ApiResponse.success(
      res,
      history,
      'Personal medical history retrieved successfully in read-only mode'
    );
  } catch (error) {
    next(error);
  }
};
