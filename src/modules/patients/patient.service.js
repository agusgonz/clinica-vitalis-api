import { Patient } from './patient.model.js';
import { ApiError } from '../../utils/apiError.js';

/**
 * Registers a new patient in the clinical registry (Admin role)
 * @param {Object} data - Patient demographic data
 * @returns {Promise<Object>} Created patient
 */
export const createPatient = async (data) => {
  const { dni, firstName, lastName, birthDate, gender, phone, address } = data;

  // 1. Validate DNI uniqueness as a unique business identifier
  const existing = await Patient.findOne({ dni });
  if (existing) {
    throw new ApiError(409, 'A patient with the provided DNI is already registered');
  }

  // 2. Create Patient document (initially without a user account when added administratively)
  const patient = new Patient({
    dni,
    firstName,
    lastName,
    birthDate: new Date(birthDate),
    gender,
    phone: phone || '',
    address: address || ''
  });

  await patient.save();
  return patient;
};

/**
 * Retrieves the patient registry with search and pagination support
 * @param {Object} queryParams - { search, dni, page, limit }
 * @returns {Promise<Object>} { patients, total, page, limit, totalPages }
 */
export const getPatients = async ({ search, dni, page = 1, limit = 10 }) => {
  const query = {};

  if (dni) {
    query.dni = { $regex: dni.trim(), $options: 'i' };
  }

  if (search) {
    const searchRegex = { $regex: search.trim(), $options: 'i' };
    query.$or = [{ dni: searchRegex }, { firstName: searchRegex }, { lastName: searchRegex }];
  }

  const skip = (page - 1) * limit;

  const [patients, total] = await Promise.all([
    Patient.find(query)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate('userId', 'email isActive'),
    Patient.countDocuments(query)
  ]);

  return {
    patients,
    total,
    page: Number(page),
    limit: Number(limit),
    totalPages: Math.ceil(total / limit)
  };
};

/**
 * Retrieves a patient's individual demographic record by ID
 * @param {string} id - Patient ObjectId
 * @returns {Promise<Object>} Patient record
 */
export const getPatientById = async (id) => {
  const patient = await Patient.findById(id).populate('userId', 'email isActive');
  if (!patient) {
    throw new ApiError(404, 'Patient not found');
  }
  return patient;
};

/**
 * Updates a patient's demographic and contact details
 * @param {string} id - Patient ObjectId
 * @param {Object} updateData - Fields to update
 * @returns {Promise<Object>} Updated patient
 */
export const updatePatient = async (id, updateData) => {
  const patient = await Patient.findById(id);
  if (!patient) {
    throw new ApiError(404, 'Patient not found');
  }

  const allowedFields = ['firstName', 'lastName', 'birthDate', 'gender', 'phone', 'address'];
  for (const field of allowedFields) {
    if (updateData[field] !== undefined) {
      if (field === 'birthDate') {
        patient.birthDate = new Date(updateData.birthDate);
      } else {
        patient[field] = updateData[field];
      }
    }
  }

  await patient.save();
  return patient;
};
