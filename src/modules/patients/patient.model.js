import mongoose from 'mongoose';
import { GENDERS_LIST } from '../../constants/genders.js';

const patientSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true
    },
    dni: {
      type: String,
      required: [true, 'DNI is required'],
      unique: true,
      trim: true
    },
    firstName: {
      type: String,
      required: [true, 'First name is required'],
      trim: true
    },
    lastName: {
      type: String,
      required: [true, 'Last name is required'],
      trim: true
    },
    birthDate: {
      type: Date,
      required: [true, 'Birth date is required']
    },
    gender: {
      type: String,
      enum: {
        values: GENDERS_LIST,
        message: 'Gender must be M, F or OTHER'
      },
      required: [true, 'Gender is required']
    },
    phone: {
      type: String,
      trim: true,
      default: ''
    },
    address: {
      type: String,
      trim: true,
      default: ''
    }
  },
  {
    timestamps: true
  }
);

// Indexes to optimize alphabetical sorting, lookups, and administrative pagination (avoids in-memory sort)
patientSchema.index({ lastName: 1, firstName: 1 });
patientSchema.index({ createdAt: -1 });

export const Patient = mongoose.model('Patient', patientSchema, 'patients');
export default Patient;
