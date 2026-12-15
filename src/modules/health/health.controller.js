import { ApiResponse } from '../../utils/apiResponse.js';
import { getDBStatus } from '../../config/db.js';

export const getHealth = (req, res) => {
  const healthData = {
    uptime: `${Math.floor(process.uptime())}s`,
    timestamp: new Date().toISOString(),
    environment: process.env.NODE_ENV || 'development',
    service: 'Clinica Vitalis Backend API',
    database: {
      status: getDBStatus()
    }
  };

  return ApiResponse.success(res, healthData, 'Service operational');
};
