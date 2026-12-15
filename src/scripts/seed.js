import path from 'path';
import { fileURLToPath } from 'url';
import { connectDB, disconnectDB } from '../config/db.js';
import { config } from '../config/env.js';
import { User } from '../modules/auth/user.model.js';
import { ROLES } from '../constants/roles.js';

/**
 * Idempotently provisions the initial administrative user account
 * using credentials configured in environment variables (.env).
 * @returns {Promise<{ adminUser: import('mongoose').Document, adminEmail: string, status: 'created' | 'updated' | 'existing' }>}
 */
export const ensureAdminUser = async () => {
  const rawEmail = config.initialAdmin?.email || process.env.INITIAL_ADMIN_EMAIL;
  const adminEmail = typeof rawEmail === 'string' ? rawEmail.toLowerCase().trim() : '';
  const adminPassword = config.initialAdmin?.password || process.env.INITIAL_ADMIN_PASSWORD || '';

  if (!adminEmail || !adminPassword) {
    throw new Error(
      'Missing INITIAL_ADMIN_EMAIL or INITIAL_ADMIN_PASSWORD. Configure both in your .env file before running the seed.'
    );
  }

  let adminUser = await User.findOne({ email: adminEmail });
  let status = 'existing';

  if (adminUser) {
    if (adminUser.role !== ROLES.ADMIN || !adminUser.isActive) {
      adminUser.role = ROLES.ADMIN;
      adminUser.isActive = true;
      await adminUser.save();
      status = 'updated';
    }
  } else {
    adminUser = await User.create({
      email: adminEmail,
      password: adminPassword,
      role: ROLES.ADMIN,
      isActive: true
    });
    status = 'created';
  }

  return { adminUser, adminEmail, status };
};

/**
 * Executes the idempotent database seed.
 * Provisions only the initial admin user from environment variables across all environments;
 * demo domain data is delegated to the Postman collection.
 */
export const runSeed = async () => {
  console.log('\n=============================================================');
  console.log('🌱 [Clinica Vitalis] Initializing base data (Database Seed)');
  console.log(`🧭 Environment: ${config.nodeEnv}`);
  console.log('=============================================================\n');

  const conn = await connectDB();
  if (!conn) {
    console.error('❌ Critical error: Unable to connect to the database to execute seed.');
    process.exit(1);
    return;
  }

  try {
    const { adminEmail, status: adminStatus } = await ensureAdminUser();
    console.log(
      `${adminStatus === 'created' ? '✅' : 'ℹ️'} Admin user (${adminEmail}): ${adminStatus}.`
    );

    console.log('\n-------------------------------------------------------------');
    console.log('📋 ADMINISTRATIVE ACCESS SUMMARY:');
    console.log(`📧 Email:    ${adminEmail}`);
    console.log('🔑 Password: [configured via INITIAL_ADMIN_PASSWORD in .env]');
    console.log(`🛡️ Role:     ${ROLES.ADMIN}`);
    console.log('-------------------------------------------------------------');
    console.log(
      'ℹ️ Demo data (patients, practitioners, schedules, appointments) is managed via Postman.'
    );

    console.log('\n👉 HOW TO USE IN SWAGGER UI:');
    console.log('1. Go to: http://localhost:3000/api/docs');
    console.log('2. Execute POST /api/v1/auth/login with your configured admin credentials.');
    console.log('3. Copy the "accessToken" value from the response.');
    console.log('4. Click the green "Authorize" button (top right), paste the token and confirm.');
    console.log('5. Done! You can now execute protected endpoints.\n');
  } catch (error) {
    console.error(`❌ Unexpected error during seed: ${error.message}`);
    process.exit(1);
  } finally {
    await disconnectDB();
  }
};

const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  runSeed();
}
