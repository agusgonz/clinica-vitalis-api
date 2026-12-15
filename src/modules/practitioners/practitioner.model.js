import mongoose from 'mongoose';

const practitionerSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Associated user is required'],
      unique: true
    },
    licenseNumber: {
      type: String,
      required: [true, 'Medical license number is required'],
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
    specialties: {
      type: [String],
      required: [true, 'At least one medical specialty must be specified'],
      validate: {
        validator: (v) => Array.isArray(v) && v.length > 0,
        message: 'Must contain at least one specialty'
      },
      index: true
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true
    }
  },
  {
    timestamps: true
  }
);

// Multikey index for efficient specialty searches
practitionerSchema.index({ specialties: 1, isActive: 1 });
// Compound index for alphabetical sorting in practitioner listings
practitionerSchema.index({ lastName: 1, firstName: 1 });

export const Practitioner = mongoose.model('Practitioner', practitionerSchema, 'practitioners');
export default Practitioner;
