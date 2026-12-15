import mongoose from 'mongoose';
import bcrypt from 'bcrypt';
import { ROLES_LIST } from '../../constants/roles.js';

export const FCM_DEVICE_TYPES = ['android', 'ios', 'web', 'unknown'];

const fcmTokenSchema = new mongoose.Schema(
  {
    token: {
      type: String,
      required: [true, 'FCM token is required'],
      trim: true
    },
    device: {
      type: String,
      enum: {
        values: FCM_DEVICE_TYPES,
        message: 'Device must be: android, ios, web or unknown'
      },
      default: 'unknown',
      trim: true
    },
    updatedAt: {
      type: Date,
      default: Date.now
    }
  },
  { _id: false }
);

const userSchema = new mongoose.Schema(
  {
    email: {
      type: String,
      required: [true, 'Email is required'],
      unique: true,
      lowercase: true,
      trim: true
    },
    password: {
      type: String,
      required: [true, 'Password is required'],
      select: false
    },
    role: {
      type: String,
      enum: {
        values: ROLES_LIST,
        message: 'Invalid role. Must be: patient, admin or practitioner'
      },
      required: [true, 'Role is required']
    },
    profileModel: {
      type: String,
      enum: ['Patient', 'Practitioner', 'Admin'],
      required: false
    },
    profileId: {
      type: mongoose.Schema.Types.ObjectId,
      refPath: 'profileModel',
      default: null
    },
    isActive: {
      type: Boolean,
      default: true
    },
    fcmTokens: {
      type: [fcmTokenSchema],
      default: []
    }
  },
  {
    timestamps: true,
    toJSON: {
      transform: (doc, ret) => {
        delete ret.password;
        delete ret.fcmTokens;
        return ret;
      }
    }
  }
);

// Index to optimize reverse user lookups by associated profile
userSchema.index({ profileId: 1 });

// Multikey index to optimize FCM token lookup, cross-account cleanup, and dead-token removal
userSchema.index({ 'fcmTokens.token': 1 });

// Automatically hash password on creation or modification
userSchema.pre('save', async function (next) {
  if (!this.isModified('password')) {
    return next();
  }

  try {
    const salt = await bcrypt.genSalt(10);
    this.password = await bcrypt.hash(this.password, salt);
    next();
  } catch (error) {
    next(error);
  }
});

// Instance method to verify candidate password
userSchema.methods.comparePassword = async function (candidatePassword) {
  return bcrypt.compare(candidatePassword, this.password);
};

export const User = mongoose.model('User', userSchema);
export default User;
