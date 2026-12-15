import { Router } from 'express';
import healthRoutes from '../modules/health/health.routes.js';
import authRoutes from '../modules/auth/auth.routes.js';
import patientRoutes from '../modules/patients/patient.routes.js';
import practitionerRoutes from '../modules/practitioners/practitioner.routes.js';
import scheduleRoutes from '../modules/schedules/schedule.routes.js';
import appointmentRoutes from '../modules/appointments/appointment.routes.js';
import encounterRoutes from '../modules/clinical/encounter.routes.js';
import notificationRoutes from '../modules/notifications/notification.routes.js';

const router = Router();

router.use('/health', healthRoutes);
router.use('/auth', authRoutes);
router.use('/patients', patientRoutes);
router.use('/practitioners', practitionerRoutes);
router.use('/availability', scheduleRoutes);
router.use('/appointments', appointmentRoutes);
router.use('/encounters', encounterRoutes);
router.use('/notifications', notificationRoutes);

export default router;
