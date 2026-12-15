import { ApiResponse } from '../../utils/apiResponse.js';
import { ROLES } from '../../constants/roles.js';
import * as appointmentService from './appointment.service.js';
import * as notificationService from '../notifications/notification.service.js';

export const create = async (req, res, next) => {
  try {
    const appointment = await appointmentService.createAppointment(req.body, req.user);

    // Only notify the patient when a third party (e.g. admin) books on their behalf
    if (req.user?.role !== ROLES.PATIENT) {
      notificationService.dispatchNotificationAsync(
        () => notificationService.notifyAppointmentBooked(appointment),
        'Appointment booking push notification failed'
      );
    }

    return ApiResponse.created(res, appointment, 'Medical appointment booked successfully');
  } catch (error) {
    next(error);
  }
};

export const getMyAppointments = async (req, res, next) => {
  try {
    const result = await appointmentService.getMyAppointments(req.user.patientId, req.query);
    return ApiResponse.success(
      res,
      result.appointments,
      'Personal appointments retrieved successfully',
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

export const cancel = async (req, res, next) => {
  try {
    const appointment = await appointmentService.cancelAppointment(
      req.params.id,
      req.user,
      req.body?.cancellationReason
    );

    // Only notify the patient when cancelled by a third party (practitioner or admin)
    if (req.user?.role === ROLES.PRACTITIONER || req.user?.role === ROLES.ADMIN) {
      notificationService.dispatchNotificationAsync(
        () =>
          notificationService.notifyAppointmentCancelled(appointment, {
            cancelledByRole: req.user.role
          }),
        'Appointment cancellation push notification failed'
      );
    }

    return ApiResponse.success(res, appointment, 'Medical appointment cancelled successfully');
  } catch (error) {
    next(error);
  }
};

export const getAll = async (req, res, next) => {
  try {
    const result = await appointmentService.getAllAppointments(req.query);
    return ApiResponse.success(
      res,
      result.appointments,
      'Operational appointment grid retrieved successfully',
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
    const appointment = await appointmentService.updateAppointment(req.params.id, req.body);

    notificationService.dispatchNotificationAsync(
      () =>
        notificationService.notifyAppointmentUpdated(appointment, {
          updatedByRole: req.user?.role
        }),
      'Appointment update push notification failed'
    );

    return ApiResponse.success(res, appointment, 'Medical appointment updated successfully');
  } catch (error) {
    next(error);
  }
};
