import mongoose from 'mongoose';
import { PROBLEM_CATEGORIES_LIST } from '../../constants/problemCategories.js';

const medicalProblemSchema = new mongoose.Schema(
  {
    patientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Patient',
      required: [true, 'Patient is required'],
      index: true
    },
    practitionerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Practitioner',
      required: [true, 'Practitioner is required'],
      index: true
    },
    encounterId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Encounter',
      default: null
    },
    title: {
      type: String,
      required: [true, 'Diagnosis or medical problem title is required'],
      trim: true
    },
    category: {
      type: String,
      enum: {
        values: PROBLEM_CATEGORIES_LIST,
        message: 'Category must be: acute, chronic or history'
      },
      required: [true, 'Medical problem category is required']
    },
    diagnosisDate: {
      type: Date,
      default: Date.now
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

// Compound index for listing a patient's medical problems (ESR Rule: Equality patientId, isActive -> Sort diagnosisDate)
medicalProblemSchema.index({ patientId: 1, isActive: 1, diagnosisDate: -1 });

// Compound index for filtering patient diagnoses by category (acute, chronic, history)
medicalProblemSchema.index({ patientId: 1, category: 1 });

// Sparse index for optional link to the clinical encounter where it was recorded
medicalProblemSchema.index({ encounterId: 1 }, { sparse: true });

export const MedicalProblem = mongoose.model(
  'MedicalProblem',
  medicalProblemSchema,
  'medical_problems'
);
export default MedicalProblem;
