import { ApiResponse } from '../../utils/apiResponse.js';
import * as scheduleService from './schedule.service.js';

export const create = async (req, res, next) => {
  try {
    const practitionerId = req.params.id;
    const result = await scheduleService.createSchedule(practitionerId, req.body);
    return ApiResponse.created(res, result, 'Schedule availability configured successfully');
  } catch (error) {
    next(error);
  }
};

export const getAvailability = async (req, res, next) => {
  try {
    const practitionerId = req.query.practitionerId || req.params.id;
    const { date, office, specialty } = req.query;

    const slots = await scheduleService.getAvailableSlots({
      practitionerId,
      date,
      office,
      specialty
    });

    return ApiResponse.success(
      res,
      slots,
      'Available appointment slots retrieved successfully',
      200,
      {
        practitionerId,
        date,
        total: slots.length
      }
    );
  } catch (error) {
    next(error);
  }
};
