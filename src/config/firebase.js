import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import { config } from './env.js';
import { sanitizeLogText } from '../middlewares/logger.middleware.js';

let messagingOverride = null;

/**
 * Initializes the Firebase Admin app idempotently and returns the Messaging instance.
 * Returns null silently when FIREBASE_SERVICE_ACCOUNT_KEY is not configured.
 * @returns {import('firebase-admin/messaging').Messaging | null}
 */
export const getFirebaseMessaging = () => {
  if (messagingOverride) {
    return messagingOverride;
  }

  const serviceAccount = config.firebase?.serviceAccountKey;
  if (!serviceAccount) {
    return null;
  }

  try {
    const existingApps = getApps();
    const firebaseApp =
      existingApps.length > 0
        ? existingApps[0]
        : initializeApp({
            credential: cert(serviceAccount)
          });

    return getMessaging(firebaseApp);
  } catch (error) {
    console.error(
      `[Firebase Error] Failed to initialize Firebase Admin SDK: ${sanitizeLogText(error.message)}`
    );
    return null;
  }
};

/**
 * Logs Firebase dispatch errors safely outside domain modules (PII/PHI redaction compliance).
 * @param {string} context
 * @param {unknown} error
 */
export const logFirebaseError = (context, error) => {
  const rawMessage = error instanceof Error ? error.message : String(error || 'Unknown error');
  console.error(`[Firebase Error] ${context}: ${sanitizeLogText(rawMessage)}`);
};

/**
 * Test helper to inject or clear a mock Messaging client without mutating module state across suites.
 * @param {import('firebase-admin/messaging').Messaging | null} client
 */
export const setFirebaseMessagingForTest = (client) => {
  messagingOverride = client;
};
