import { User } from '../auth/user.model.js';
import { Patient } from '../patients/patient.model.js';
import { Practitioner } from '../practitioners/practitioner.model.js';
import { getFirebaseMessaging, logFirebaseError } from '../../config/firebase.js';
import { ApiError } from '../../utils/apiError.js';
import { ROLES } from '../../constants/roles.js';
import { APPOINTMENT_STATUS } from '../../constants/appointmentStatus.js';

const INVALID_FCM_ERROR_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token'
]);

export const CLINICAL_COALESCE_WINDOW_MS = 10 * 60 * 1000;
const MAX_COALESCE_CACHE_SIZE = 1000;

const pendingNotifications = new Set();
const clinicalNotificationCache = new Map();

const pruneExpiredClinicalCache = (now = Date.now()) => {
  for (const [key, expiresAt] of clinicalNotificationCache.entries()) {
    if (expiresAt <= now) {
      clinicalNotificationCache.delete(key);
    }
  }

  if (clinicalNotificationCache.size > MAX_COALESCE_CACHE_SIZE) {
    const excess = clinicalNotificationCache.size - MAX_COALESCE_CACHE_SIZE;
    let removed = 0;
    for (const key of clinicalNotificationCache.keys()) {
      clinicalNotificationCache.delete(key);
      removed += 1;
      if (removed >= excess) break;
    }
  }
};

const buildClinicalCoalesceKey = (patientRef, encounterRef) => {
  const patientId = resolveRefId(patientRef);
  const encounterId = resolveRefId(encounterRef);
  if (!patientId || !encounterId) return null;
  return `${String(patientId)}:${String(encounterId)}`;
};

const isClinicalUpdateCoalesced = (coalesceKey, now = Date.now()) => {
  if (!coalesceKey) return false;
  const expiresAt = clinicalNotificationCache.get(coalesceKey);
  if (!expiresAt) return false;
  if (expiresAt <= now) {
    clinicalNotificationCache.delete(coalesceKey);
    return false;
  }
  return true;
};

const markClinicalUpdateNotified = (coalesceKey, now = Date.now()) => {
  if (!coalesceKey) return;
  pruneExpiredClinicalCache(now);
  clinicalNotificationCache.set(coalesceKey, now + CLINICAL_COALESCE_WINDOW_MS);
};

/**
 * Schedules a push notification task in the background without blocking the HTTP response cycle.
 * Captures and logs any rejection via `logFirebaseError` to prevent unhandledRejection crashes.
 *
 * @param {() => Promise<unknown>} taskFn
 * @param {string} [errorContext='Async push notification dispatch failed']
 * @returns {Promise<void> | null}
 */
export const dispatchNotificationAsync = (
  taskFn,
  errorContext = 'Async push notification dispatch failed'
) => {
  if (typeof taskFn !== 'function') {
    return null;
  }

  const job = Promise.resolve()
    .then(() => taskFn())
    .catch((error) => {
      logFirebaseError(errorContext, error);
    })
    .finally(() => {
      pendingNotifications.delete(job);
    });

  pendingNotifications.add(job);
  return job;
};

/**
 * Waits for all in-flight background push notifications to settle.
 * Used during graceful shutdown and deterministic Jest test assertions.
 *
 * @returns {Promise<void>}
 */
export const flushPendingNotifications = async () => {
  while (pendingNotifications.size > 0) {
    const batch = Array.from(pendingNotifications);
    await Promise.allSettled(batch);
  }
};

export const flushPendingNotificationsForTest = flushPendingNotifications;

/**
 * Test helper to reset the in-memory clinical notification coalescing cache between test cases.
 */
export const clearClinicalNotificationCacheForTest = () => {
  clinicalNotificationCache.clear();
};

const CLINICAL_NOTIFICATION_TEMPLATES = {
  encounterCreated: {
    body: 'Se registró una nueva consulta médica en tu historial clínico.',
    event: 'CLINICAL_ENCOUNTER_CREATED',
    idKey: 'encounterId'
  },
  vitalsRecorded: {
    body: 'Se registraron nuevos signos vitales en tu historial clínico.',
    event: 'CLINICAL_VITALS_RECORDED',
    idKey: 'encounterId'
  },
  soapRecorded: {
    body: 'Tu médico registró nuevas notas de evolución en tu historial clínico.',
    event: 'CLINICAL_SOAP_RECORDED',
    idKey: 'encounterId'
  },
  medicalProblemRecorded: {
    body: 'Tenés una actualización en tu historial clínico. Ingresá a la app para consultarla.',
    event: 'MEDICAL_PROBLEM_RECORDED',
    idKey: 'problemId'
  }
};

/**
 * Extracts a raw ID string/ObjectId whether a reference field is populated or not.
 * @param {unknown} refValue
 * @returns {unknown}
 */
const resolveRefId = (refValue) => {
  if (refValue && typeof refValue === 'object' && '_id' in refValue) {
    return refValue._id;
  }
  return refValue;
};

/**
 * Formats a Date or ISO date string safely as YYYY-MM-DD without exposing clinical details.
 * @param {Date | string | undefined} dateValue
 * @returns {string}
 */
const formatAppointmentDate = (dateValue) => {
  if (!dateValue) return '';
  const parsed = dateValue instanceof Date ? dateValue : new Date(dateValue);
  if (Number.isNaN(parsed.getTime())) return '';
  return parsed.toISOString().slice(0, 10);
};

/**
 * Formats a Date or ISO date string as DD/MM/YYYY for patient-facing messages.
 * @param {Date | string | undefined} dateValue
 * @returns {string}
 */
const formatAppointmentDateDDMMYYYY = (dateValue) => {
  const isoDate = formatAppointmentDate(dateValue);
  if (!isoDate) return '';
  const [year, month, day] = isoDate.split('-');
  return `${day}/${month}/${year}`;
};

/**
 * Safely resolves a practitioner's full name without throwing if the lookup fails.
 * @param {string | import('mongoose').Types.ObjectId | Object} practitionerRef
 * @returns {Promise<string>}
 */
const resolvePractitionerName = async (practitionerRef) => {
  if (!practitionerRef) return '';

  if (
    typeof practitionerRef === 'object' &&
    ('firstName' in practitionerRef || 'lastName' in practitionerRef)
  ) {
    return [practitionerRef.firstName, practitionerRef.lastName].filter(Boolean).join(' ').trim();
  }

  try {
    const practitionerId = resolveRefId(practitionerRef);
    if (!practitionerId) return '';
    const practitioner = await Practitioner.findById(practitionerId).select('firstName lastName');
    if (!practitioner) return '';
    return [practitioner.firstName, practitioner.lastName].filter(Boolean).join(' ').trim();
  } catch (error) {
    logFirebaseError('Failed resolving practitioner details for push notification', error);
    return '';
  }
};

/**
 * Registers or refreshes an FCM device token for the authenticated user.
 * Detaches the token from any other account on the same physical device to protect privacy.
 *
 * @param {string} userId - Authenticated User ObjectId
 * @param {Object} payload - { token, device }
 * @returns {Promise<Object>} { registered, device, activeDevicesCount }
 */
export const registerFcmToken = async (userId, { token, device = 'unknown' }) => {
  const user = await User.findById(userId);
  if (!user || !user.isActive) {
    throw new ApiError(404, 'User not found or inactive');
  }

  // Ensure a shared device token is never kept on a previous user account
  await User.updateMany(
    { _id: { $ne: user._id }, 'fcmTokens.token': token },
    { $pull: { fcmTokens: { token } } }
  );

  // Replace existing entry for the same token or append a new device entry
  const existingTokens = (user.fcmTokens || []).filter((entry) => entry.token !== token);
  existingTokens.push({
    token,
    device,
    updatedAt: new Date()
  });

  user.fcmTokens = existingTokens;
  await user.save();

  return {
    registered: true,
    device,
    activeDevicesCount: user.fcmTokens.length
  };
};

/**
 * Unregisters an FCM device token from the authenticated user (e.g. on logout).
 *
 * @param {string} userId - Authenticated User ObjectId
 * @param {string} token - FCM device token
 * @returns {Promise<Object>} { unregistered, activeDevicesCount }
 */
export const unregisterFcmToken = async (userId, token) => {
  const user = await User.findByIdAndUpdate(
    userId,
    { $pull: { fcmTokens: { token } } },
    { new: true }
  );

  if (!user) {
    throw new ApiError(404, 'User not found');
  }

  return {
    unregistered: true,
    activeDevicesCount: (user.fcmTokens || []).length
  };
};

/**
 * Resolves the active User account associated with a Patient ID.
 * @param {string | import('mongoose').Types.ObjectId | Object} patientRef
 * @returns {Promise<Object | null>}
 */
const findPatientUserWithTokens = async (patientRef) => {
  const patientId = resolveRefId(patientRef);
  if (!patientId) return null;

  let user = await User.findOne({
    profileId: patientId,
    role: ROLES.PATIENT,
    isActive: true
  }).select('_id fcmTokens');

  if (!user) {
    const patient = await Patient.findById(patientId).select('userId');
    if (patient?.userId) {
      user = await User.findOne({
        _id: patient.userId,
        isActive: true
      }).select('_id fcmTokens');
    }
  }

  return user;
};

/**
 * Sends a privacy-safe multicast push notification to all registered devices of a User.
 * Never throws so domain operations (appointments/encounters) remain resilient if FCM fails.
 *
 * @param {Object | null} user - User document containing _id and fcmTokens
 * @param {Object} notificationPayload - { title, body, data }
 * @returns {Promise<Object>} Dispatch summary
 */
export const sendPushToUser = async (user, { title, body, data = {} }) => {
  const messaging = getFirebaseMessaging();
  if (!messaging) {
    return { sent: false, reason: 'firebase_not_configured', successCount: 0, failureCount: 0 };
  }

  if (!user) {
    return { sent: false, reason: 'user_not_found', successCount: 0, failureCount: 0 };
  }

  const tokens = [...new Set((user.fcmTokens || []).map((entry) => entry.token).filter(Boolean))];
  if (tokens.length === 0) {
    return { sent: false, reason: 'no_tokens', successCount: 0, failureCount: 0 };
  }

  // FCM requires every entry in `data` to be a string
  const stringifiedData = Object.fromEntries(
    Object.entries(data)
      .filter(([, value]) => value !== undefined && value !== null)
      .map(([key, value]) => [key, String(value)])
  );

  const multicastMessage = {
    tokens,
    notification: { title, body },
    data: stringifiedData,
    android: { priority: 'high' },
    apns: { payload: { aps: { sound: 'default' } } }
  };

  try {
    const batchResponse = await messaging.sendEachForMulticast(multicastMessage);

    const deadTokens = [];
    (batchResponse.responses || []).forEach((item, index) => {
      if (!item.success && INVALID_FCM_ERROR_CODES.has(item.error?.code)) {
        deadTokens.push(tokens[index]);
      }
    });

    if (deadTokens.length > 0 && user._id) {
      await User.updateOne(
        { _id: user._id },
        { $pull: { fcmTokens: { token: { $in: deadTokens } } } }
      );
    }

    return {
      sent: batchResponse.successCount > 0,
      successCount: batchResponse.successCount || 0,
      failureCount: batchResponse.failureCount || 0,
      removedTokensCount: deadTokens.length
    };
  } catch (error) {
    logFirebaseError('Push notification dispatch failed', error);
    return { sent: false, reason: 'dispatch_error', successCount: 0, failureCount: tokens.length };
  }
};

/**
 * Dispatches a privacy-safe notification to the patient linked to a Patient profile.
 * @param {string | import('mongoose').Types.ObjectId | Object} patientId
 * @param {Object} payload - { title, body, data }
 * @returns {Promise<Object>}
 */
export const sendPushToPatient = async (patientId, payload) => {
  if (!getFirebaseMessaging()) {
    return { sent: false, reason: 'firebase_not_configured', successCount: 0, failureCount: 0 };
  }

  try {
    const user = await findPatientUserWithTokens(patientId);
    return await sendPushToUser(user, payload);
  } catch (error) {
    logFirebaseError('Failed resolving patient user for push notification', error);
    return { sent: false, reason: 'resolution_error', successCount: 0, failureCount: 0 };
  }
};

/**
 * Shared helper for clinical record push alerts (Laws 25.326 & 26.529: strictly generic visual text).
 * Coalesces repeated clinical updates sharing the same patient + encounter within CLINICAL_COALESCE_WINDOW_MS
 * so a single medical consultation does not spam the patient with multiple identical alerts.
 *
 * @param {Object} entity - Encounter or MedicalProblem document
 * @param {keyof CLINICAL_NOTIFICATION_TEMPLATES} templateKey
 * @returns {Promise<Object | null>}
 */
const notifyClinicalUpdate = async (entity, templateKey) => {
  if (!entity?.patientId) return null;
  const { body, event, idKey } = CLINICAL_NOTIFICATION_TEMPLATES[templateKey];

  const encounterRef = templateKey === 'medicalProblemRecorded' ? entity.encounterId : entity._id;
  const coalesceKey = buildClinicalCoalesceKey(entity.patientId, encounterRef);

  if (coalesceKey && isClinicalUpdateCoalesced(coalesceKey)) {
    return { sent: false, reason: 'coalesced', successCount: 0, failureCount: 0 };
  }

  if (coalesceKey) {
    markClinicalUpdateNotified(coalesceKey);
  }

  const result = await sendPushToPatient(entity.patientId, {
    title: 'Historial clínico actualizado',
    body,
    data: {
      event,
      [idKey]: entity._id
    }
  });

  if (
    coalesceKey &&
    !result?.sent &&
    (result?.reason === 'firebase_not_configured' || result?.reason === 'dispatch_error')
  ) {
    clinicalNotificationCache.delete(coalesceKey);
  }

  return result;
};

// --- Domain Event Dispatchers (Laws 25.326 & 26.529: strictly generic visual text) ---

export const notifyAppointmentBooked = async (appointment) => {
  if (!appointment?.patientId) return null;
  const dateStr = formatAppointmentDate(appointment.date);
  const whenText =
    dateStr && appointment.startTime ? ` para el ${dateStr} a las ${appointment.startTime} hs` : '';

  return sendPushToPatient(appointment.patientId, {
    title: 'Turno confirmado',
    body: `Tu cita médica ha sido confirmada${whenText}.`,
    data: {
      event: 'APPOINTMENT_BOOKED',
      appointmentId: appointment._id
    }
  });
};

export const notifyAppointmentCancelled = async (appointment, { cancelledByRole } = {}) => {
  if (!appointment?.patientId) return null;
  if (!getFirebaseMessaging()) {
    return { sent: false, reason: 'firebase_not_configured', successCount: 0, failureCount: 0 };
  }

  const isoDate = formatAppointmentDate(appointment.date);
  const practitionerId = resolveRefId(appointment.practitionerId);

  let body;
  if (cancelledByRole === ROLES.PRACTITIONER || cancelledByRole === ROLES.ADMIN) {
    const displayDate = formatAppointmentDateDDMMYYYY(appointment.date);
    const practitionerName = await resolvePractitionerName(appointment.practitionerId);
    const specialtyPart = appointment.specialty ? ` de ${appointment.specialty}` : '';
    const datePart = displayDate ? ` del ${displayDate}` : '';
    const timePart = appointment.startTime ? ` a las ${appointment.startTime}` : '';
    const practitionerPart = practitionerName ? ` con ${practitionerName}` : '';
    const actorPart = cancelledByRole === ROLES.PRACTITIONER ? ' por el profesional' : '';

    body = `Tu turno${specialtyPart}${datePart}${timePart}${practitionerPart} fue cancelado${actorPart}.`;
  } else {
    const whenText =
      isoDate && appointment.startTime ? ` (${isoDate} - ${appointment.startTime} hs)` : '';
    body = `Tu cita médica${whenText} ha sido cancelada.`;
  }

  return sendPushToPatient(appointment.patientId, {
    title: 'Turno cancelado',
    body,
    data: {
      type: 'appointment_cancelled',
      event: 'APPOINTMENT_CANCELLED',
      appointmentId: appointment._id,
      date: isoDate || undefined,
      startTime: appointment.startTime,
      practitionerId
    }
  });
};

export const notifyAppointmentUpdated = async (appointment, { updatedByRole } = {}) => {
  if (!appointment?.patientId) return null;

  if (appointment.status === APPOINTMENT_STATUS.CANCELLED) {
    return notifyAppointmentCancelled(appointment, { cancelledByRole: updatedByRole });
  }

  return sendPushToPatient(appointment.patientId, {
    title: 'Turno reprogramado',
    body: 'Tu cita médica fue actualizada. Ingresá a la app para ver los nuevos detalles.',
    data: {
      event: 'APPOINTMENT_UPDATED',
      appointmentId: appointment._id
    }
  });
};

export const notifyEncounterCreated = (encounter) =>
  notifyClinicalUpdate(encounter, 'encounterCreated');

export const notifyVitalsRecorded = (encounter) =>
  notifyClinicalUpdate(encounter, 'vitalsRecorded');

export const notifySoapRecorded = (encounter) => notifyClinicalUpdate(encounter, 'soapRecorded');

export const notifyMedicalProblemRecorded = (problem) =>
  notifyClinicalUpdate(problem, 'medicalProblemRecorded');
