import mongoose from 'mongoose';

const timeRegex = /^([01]\d|2[0-3]):[0-5]\d$/;

const scheduleSchema = new mongoose.Schema(
  {
    practitionerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Practitioner',
      required: [true, 'Practitioner ID is required']
    },
    dayOfWeek: {
      type: Number,
      required: [true, 'Day of week is required'],
      min: [0, 'Day of week must be between 0 (Sunday) and 6 (Saturday)'],
      max: [6, 'Day of week must be between 0 (Sunday) and 6 (Saturday)']
    },
    startTime: {
      type: String,
      required: [true, 'Start time is required'],
      trim: true,
      match: [timeRegex, 'startTime format must be HH:mm (e.g. 08:00)']
    },
    endTime: {
      type: String,
      required: [true, 'End time is required'],
      trim: true,
      match: [timeRegex, 'endTime format must be HH:mm (e.g. 13:00)']
    },
    slotDurationMinutes: {
      type: Number,
      default: 30,
      min: [5, 'Minimum slot duration is 5 minutes'],
      max: [240, 'Maximum slot duration is 240 minutes']
    },
    office: {
      type: String,
      required: [true, 'Office is required'],
      trim: true
    },
    isActive: {
      type: Boolean,
      default: true
    }
  },
  {
    timestamps: true
  }
);

// Compound indexes to optimize practitioner lookups and office conflict detection
scheduleSchema.index({ practitionerId: 1, dayOfWeek: 1, isActive: 1 });
scheduleSchema.index({ office: 1, dayOfWeek: 1, isActive: 1 });

export const Schedule = mongoose.model('Schedule', scheduleSchema, 'schedules');
export default Schedule;
