import { User } from './user.model.js';
import { RefreshToken } from './refreshToken.model.js';
import { Patient } from '../patients/patient.model.js';
import { ApiError } from '../../utils/apiError.js';
import { generateAuthTokens, verifyRefreshToken } from '../../utils/jwt.js';
import { ROLES } from '../../constants/roles.js';

/**
 * Computes the Refresh Token expiration date based on a duration (e.g., '7d', '24h')
 */
const getRefreshTokenExpiresAt = () => {
  const defaultDays = 7;
  return new Date(Date.now() + defaultDays * 24 * 60 * 60 * 1000);
};

export const registerPatient = async (data) => {
  const { email, password, dni, firstName, lastName, birthDate, gender, phone, address } = data;

  // 1. Check if a user already exists with this email
  const existingUser = await User.findOne({ email });
  if (existingUser) {
    throw new ApiError(409, 'Email is already registered');
  }

  // 2. Check patient registry by DNI
  let patient = await Patient.findOne({ dni });
  if (patient) {
    if (patient.userId) {
      throw new ApiError(409, 'A user account is already linked to this DNI');
    }
    // If pre-registered administratively without a user account, update contact details
    if (phone) patient.phone = phone;
    if (address) patient.address = address;
  } else {
    // If not in the registry, register as a new patient
    patient = new Patient({
      dni,
      firstName,
      lastName,
      birthDate: new Date(birthDate),
      gender,
      phone: phone || '',
      address: address || ''
    });
  }

  // 3. Create user with role 'patient' linked to the profile
  const user = new User({
    email,
    password,
    role: ROLES.PATIENT,
    profileModel: 'Patient',
    profileId: patient._id
  });

  await user.save();

  // 4. Link the patient record to the new user
  patient.userId = user._id;
  await patient.save();

  // 5. Issue JWT tokens and persist Refresh Token
  const tokens = generateAuthTokens(user);
  await RefreshToken.create({
    userId: user._id,
    token: tokens.refreshToken,
    expiresAt: getRefreshTokenExpiresAt()
  });

  return {
    user: {
      id: user._id,
      email: user.email,
      role: user.role,
      patientId: patient._id
    },
    tokens
  };
};

export const login = async ({ email, password }) => {
  // 1. Find user including password hash
  const user = await User.findOne({ email }).select('+password');
  if (!user || !user.isActive) {
    throw new ApiError(401, 'Invalid credentials');
  }

  // 2. Verify password
  const isMatch = await user.comparePassword(password);
  if (!isMatch) {
    throw new ApiError(401, 'Invalid credentials');
  }

  // 3. Generate token pair
  const tokens = generateAuthTokens(user);

  // 4. Persist refresh token in database
  await RefreshToken.create({
    userId: user._id,
    token: tokens.refreshToken,
    expiresAt: getRefreshTokenExpiresAt()
  });

  return {
    user: {
      id: user._id,
      email: user.email,
      role: user.role,
      profileId: user.profileId
    },
    tokens
  };
};

export const refreshSession = async (refreshToken) => {
  // 1. Verify Refresh Token signature
  try {
    verifyRefreshToken(refreshToken);
  } catch {
    throw new ApiError(401, 'Invalid or expired refresh token');
  }

  // 2. Find token in database and ensure it has not been revoked
  const tokenDoc = await RefreshToken.findOne({
    token: refreshToken,
    revoked: false
  });

  if (!tokenDoc || tokenDoc.expiresAt < new Date()) {
    throw new ApiError(401, 'Revoked or expired refresh token');
  }

  // 3. Fetch user
  const user = await User.findById(tokenDoc.userId);
  if (!user || !user.isActive) {
    throw new ApiError(401, 'User not found or inactive');
  }

  // 4. Token rotation: revoke the previous token
  tokenDoc.revoked = true;
  await tokenDoc.save();

  // 5. Issue new token pair
  const newTokens = generateAuthTokens(user);
  await RefreshToken.create({
    userId: user._id,
    token: newTokens.refreshToken,
    expiresAt: getRefreshTokenExpiresAt()
  });

  return newTokens;
};

export const logout = async (refreshToken, { fcmToken, userId } = {}) => {
  let resolvedUserId = userId;

  if (refreshToken) {
    const tokenDoc = await RefreshToken.findOneAndUpdate(
      { token: refreshToken },
      { revoked: true }
    );

    if (tokenDoc?.userId) {
      resolvedUserId = tokenDoc.userId;
    } else if (!resolvedUserId) {
      try {
        const decoded = verifyRefreshToken(refreshToken);
        resolvedUserId = decoded.sub || decoded.id;
      } catch {
        // Ignore malformed or expired refresh tokens when resolving userId
      }
    }
  }

  if (fcmToken && resolvedUserId) {
    await User.updateOne({ _id: resolvedUserId }, { $pull: { fcmTokens: { token: fcmToken } } });
  }
};

export const getMe = async (userId) => {
  const user = await User.findById(userId);
  if (!user || !user.isActive) {
    throw new ApiError(404, 'User not found');
  }

  let profile = null;
  if (user.profileId && user.profileModel) {
    if (user.profileModel === 'Patient') {
      profile = await Patient.findById(user.profileId);
    } else if (user.profileModel === 'Practitioner') {
      const { Practitioner } = await import('../practitioners/practitioner.model.js');
      profile = await Practitioner.findById(user.profileId);
    }
  }

  return {
    id: user._id,
    email: user.email,
    role: user.role,
    profileId: user.profileId,
    profileModel: user.profileModel,
    profile
  };
};
