import { Practitioner } from './practitioner.model.js';
import { User } from '../auth/user.model.js';
import { ApiError } from '../../utils/apiError.js';
import { ROLES } from '../../constants/roles.js';

/**
 * Registers a new healthcare practitioner and creates their linked user account
 * @param {Object} data - { email, password, licenseNumber, firstName, lastName, specialties, isActive }
 * @returns {Promise<Object>} { practitioner, user }
 */
export const createPractitioner = async (data) => {
  const {
    email,
    password,
    licenseNumber,
    firstName,
    lastName,
    specialties,
    isActive = true
  } = data;

  // 1. Check if email already exists in the users collection
  const existingUser = await User.findOne({ email });
  if (existingUser) {
    throw new ApiError(409, 'Email is already registered');
  }

  // 2. Check if medical license number already exists
  const existingLicense = await Practitioner.findOne({ licenseNumber });
  if (existingLicense) {
    throw new ApiError(
      409,
      'A practitioner with the provided license number is already registered'
    );
  }

  // 3. Create user with practitioner role
  const user = new User({
    email,
    password,
    role: ROLES.PRACTITIONER,
    profileModel: 'Practitioner',
    isActive
  });

  await user.save();

  // 4. Create practitioner document linked to the user
  const practitioner = new Practitioner({
    userId: user._id,
    licenseNumber,
    firstName,
    lastName,
    specialties,
    isActive
  });

  await practitioner.save();

  // 5. Link the profile on the created user
  user.profileId = practitioner._id;
  await user.save();

  return {
    practitioner,
    user: {
      id: user._id,
      email: user.email,
      role: user.role,
      isActive: user.isActive
    }
  };
};

/**
 * Retrieves the healthcare practitioner catalog filtered by specialty, name, and active status
 * @param {Object} queryParams - { specialty, search, isActive, page, limit }
 * @returns {Promise<Object>} { practitioners, total, page, limit, totalPages }
 */
export const getPractitioners = async ({ specialty, search, isActive, page = 1, limit = 10 }) => {
  const query = {};

  if (isActive !== undefined) {
    query.isActive = isActive;
  }

  if (specialty) {
    query.specialties = { $regex: specialty.trim(), $options: 'i' };
  }

  if (search) {
    const searchRegex = { $regex: search.trim(), $options: 'i' };
    query.$or = [
      { firstName: searchRegex },
      { lastName: searchRegex },
      { licenseNumber: searchRegex }
    ];
  }

  const skip = (page - 1) * limit;

  const [practitioners, total] = await Promise.all([
    Practitioner.find(query)
      .sort({ lastName: 1, firstName: 1 })
      .skip(skip)
      .limit(limit)
      .populate('userId', 'email isActive'),
    Practitioner.countDocuments(query)
  ]);

  return {
    practitioners,
    total,
    page: Number(page),
    limit: Number(limit),
    totalPages: Math.ceil(total / limit)
  };
};

/**
 * Retrieves the profile and active settings of a practitioner by ID
 * @param {string} id - Practitioner ObjectId
 * @returns {Promise<Object>} Practitioner record
 */
export const getPractitionerById = async (id) => {
  const practitioner = await Practitioner.findById(id).populate('userId', 'email isActive');
  if (!practitioner) {
    throw new ApiError(404, 'Practitioner not found');
  }
  return practitioner;
};

/**
 * Updates license number, specialties, or active status of a practitioner
 * @param {string} id - Practitioner ObjectId
 * @param {Object} updateData - Fields to update
 * @returns {Promise<Object>} Updated practitioner
 */
export const updatePractitioner = async (id, updateData) => {
  const practitioner = await Practitioner.findById(id);
  if (!practitioner) {
    throw new ApiError(404, 'Practitioner not found');
  }

  // When updating the license number, verify it is not already used by another practitioner
  if (updateData.licenseNumber && updateData.licenseNumber !== practitioner.licenseNumber) {
    const existing = await Practitioner.findOne({
      licenseNumber: updateData.licenseNumber,
      _id: { $ne: id }
    });
    if (existing) {
      throw new ApiError(
        409,
        'Another practitioner is already registered with the provided license number'
      );
    }
    practitioner.licenseNumber = updateData.licenseNumber;
  }

  if (updateData.firstName) practitioner.firstName = updateData.firstName;
  if (updateData.lastName) practitioner.lastName = updateData.lastName;
  if (updateData.specialties) practitioner.specialties = updateData.specialties;

  // When updating active/inactive status, sync the linked user account as well
  if (updateData.isActive !== undefined) {
    practitioner.isActive = updateData.isActive;
    await User.findByIdAndUpdate(practitioner.userId, { isActive: updateData.isActive });
  }

  await practitioner.save();
  return practitioner;
};
