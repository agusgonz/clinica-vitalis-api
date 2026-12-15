import mongoose from 'mongoose';
import { APPOINTMENT_STATUS, APPOINTMENT_STATUS_LIST } from '../../constants/appointmentStatus.js';

const timeRegex = /^([01]\d|2[0-3]):[0-5]\d$/;

const appointmentSchema = new mongoose.Schema(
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
    specialty: {
      type: String,
      trim: true
    },
    office: {
      type: String,
      trim: true
    },
    date: {
      type: Date,
      required: [true, 'Appointment date is required'],
      index: true
    },
    startTime: {
      type: String,
      required: [true, 'Start time is required'],
      trim: true,
      match: [timeRegex, 'startTime format must be HH:mm (e.g. 09:30)']
    },
    endTime: {
      type: String,
      required: [true, 'End time is required'],
      trim: true,
      match: [timeRegex, 'endTime format must be HH:mm (e.g. 10:00)']
    },
    status: {
      type: String,
      enum: {
        values: APPOINTMENT_STATUS_LIST,
        message: 'Invalid appointment status. Must be: booked, cancelled or attended'
      },
      default: APPOINTMENT_STATUS.BOOKED,
      index: true
    },
    cancellationReason: {
      type: String,
      trim: true
    }
  },
  {
    timestamps: true
  }
);

// Partial unique index to ensure atomic concurrency control and prevent double booking
// Technical MongoDB note: partialFilterExpression does not support negative operators ($ne, $nin);
// the equality expression { status: 'booked' } natively supported by the engine is used.
appointmentSchema.index(
  { practitionerId: 1, date: 1, startTime: 1 },
  { unique: true, partialFilterExpression: { status: APPOINTMENT_STATUS.BOOKED } }
);

// Compound index for patient appointment history (ESR Rule: Equality patientId -> Sort date, startTime)
appointmentSchema.index({ patientId: 1, date: -1, startTime: -1 });

// Compound index for free slot calculation and practitioner availability
appointmentSchema.index({ practitionerId: 1, date: 1, status: 1 });

// Index for the clinic's daily operational grid and schedule
appointmentSchema.index({ date: 1, startTime: 1 });

export const Appointment = mongoose.model('Appointment', appointmentSchema, 'appointments');
export default Appointment;
