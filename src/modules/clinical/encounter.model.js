import mongoose from 'mongoose';

export const formVitalsSchema = new mongoose.Schema(
  {
    systolicBP: {
      type: Number,
      min: [40, 'Systolic blood pressure must be at least 40 mmHg'],
      max: [300, 'Systolic blood pressure cannot exceed 300 mmHg']
    },
    diastolicBP: {
      type: Number,
      min: [20, 'Diastolic blood pressure must be at least 20 mmHg'],
      max: [200, 'Diastolic blood pressure cannot exceed 200 mmHg']
    },
    weight: {
      type: Number,
      min: [0.5, 'Weight must be at least 0.5 kg'],
      max: [500, 'Weight cannot exceed 500 kg']
    },
    temperature: {
      type: Number,
      min: [30, 'Temperature must be at least 30 °C'],
      max: [45, 'Temperature cannot exceed 45 °C']
    }
  },
  { _id: false }
);

export const formSoapSchema = new mongoose.Schema(
  {
    subjective: {
      type: String,
      trim: true
    },
    objective: {
      type: String,
      trim: true
    },
    assessment: {
      type: String,
      trim: true
    },
    plan: {
      type: String,
      trim: true
    }
  },
  { _id: false }
);

const encounterSchema = new mongoose.Schema(
  {
    appointmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Appointment',
      default: null
    },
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
    reasonForVisit: {
      type: String,
      required: [true, 'Reason for visit is required'],
      trim: true
    },
    vitals: {
      type: formVitalsSchema,
      default: null
    },
    soap: {
      type: formSoapSchema,
      default: null
    },
    date: {
      type: Date,
      default: Date.now,
      index: true
    }
  },
  {
    timestamps: true
  }
);

// Compound index for patient clinical history (ESR Rule: Equality patientId -> Sort date descending)
encounterSchema.index({ patientId: 1, date: -1 });

// Compound index for querying encounters by practitioner and date
encounterSchema.index({ practitionerId: 1, date: -1 });

// Sparse index for optional link to a scheduled medical appointment (walk-in care allowed)
encounterSchema.index({ appointmentId: 1 }, { sparse: true });

export const Encounter = mongoose.model('Encounter', encounterSchema, 'encounters');
export default Encounter;
