import { ROLES, ROLES_LIST } from '../src/constants/roles.js';
import { APPOINTMENT_STATUS, APPOINTMENT_STATUS_LIST } from '../src/constants/appointmentStatus.js';
import { PROBLEM_CATEGORIES, PROBLEM_CATEGORIES_LIST } from '../src/constants/problemCategories.js';
import { GENDERS, GENDERS_LIST } from '../src/constants/genders.js';
import { User } from '../src/modules/auth/user.model.js';
import { Patient } from '../src/modules/patients/patient.model.js';
import { Appointment } from '../src/modules/appointments/appointment.model.js';
import { MedicalProblem } from '../src/modules/clinical/medicalProblem.model.js';

describe('Unit - English Domain Enums', () => {
  describe('Constant definitions and value lists', () => {
    it('ROLES must define domain roles in English', () => {
      expect(ROLES).toEqual({
        PATIENT: 'patient',
        ADMIN: 'admin',
        PRACTITIONER: 'practitioner'
      });
      expect(ROLES_LIST).toEqual(['patient', 'admin', 'practitioner']);
      expect(ROLES_LIST).toEqual(Object.values(ROLES));
    });

    it('APPOINTMENT_STATUS must define appointment statuses in English', () => {
      expect(APPOINTMENT_STATUS).toEqual({
        BOOKED: 'booked',
        CANCELLED: 'cancelled',
        ATTENDED: 'attended'
      });
      expect(APPOINTMENT_STATUS_LIST).toEqual(['booked', 'cancelled', 'attended']);
      expect(APPOINTMENT_STATUS_LIST).toEqual(Object.values(APPOINTMENT_STATUS));
    });

    it('PROBLEM_CATEGORIES must define clinical categories in English', () => {
      expect(PROBLEM_CATEGORIES).toEqual({
        ACUTE: 'acute',
        CHRONIC: 'chronic',
        HISTORY: 'history'
      });
      expect(PROBLEM_CATEGORIES_LIST).toEqual(['acute', 'chronic', 'history']);
      expect(PROBLEM_CATEGORIES_LIST).toEqual(Object.values(PROBLEM_CATEGORIES));
    });

    it('GENDERS must define gender values in English', () => {
      expect(GENDERS).toEqual({
        MALE: 'M',
        FEMALE: 'F',
        OTHER: 'OTHER'
      });
      expect(GENDERS_LIST).toEqual(['M', 'F', 'OTHER']);
      expect(GENDERS_LIST).toEqual(Object.values(GENDERS));
    });
  });

  describe('Mongoose schema validation against English and legacy enums', () => {
    it('User.role must accept ROLES_LIST and reject legacy Spanish values', () => {
      expect(User.schema.path('role').enumValues).toEqual(ROLES_LIST);

      for (const role of ROLES_LIST) {
        const err = new User({ role }).validateSync(['role']);
        expect(err).toBeUndefined();
      }

      for (const legacyRole of ['paciente', 'administrativo', 'profesional']) {
        const err = new User({ role: legacyRole }).validateSync(['role']);
        expect(err?.errors?.role).toBeDefined();
      }
    });

    it('Appointment.status must default to booked, accept APPOINTMENT_STATUS_LIST and reject legacy values', () => {
      expect(Appointment.schema.path('status').enumValues).toEqual(APPOINTMENT_STATUS_LIST);
      expect(new Appointment({}).status).toBe(APPOINTMENT_STATUS.BOOKED);

      for (const status of APPOINTMENT_STATUS_LIST) {
        const err = new Appointment({ status }).validateSync(['status']);
        expect(err).toBeUndefined();
      }

      for (const legacyStatus of ['reservada', 'cancelada', 'atendida']) {
        const err = new Appointment({ status: legacyStatus }).validateSync(['status']);
        expect(err?.errors?.status).toBeDefined();
      }
    });

    it('MedicalProblem.category must accept PROBLEM_CATEGORIES_LIST and reject legacy values', () => {
      expect(MedicalProblem.schema.path('category').enumValues).toEqual(PROBLEM_CATEGORIES_LIST);

      for (const category of PROBLEM_CATEGORIES_LIST) {
        const err = new MedicalProblem({ category }).validateSync(['category']);
        expect(err).toBeUndefined();
      }

      for (const legacyCategory of ['agudo', 'cronico', 'antecedente']) {
        const err = new MedicalProblem({ category: legacyCategory }).validateSync(['category']);
        expect(err?.errors?.category).toBeDefined();
      }
    });

    it('Patient.gender must accept GENDERS_LIST and reject legacy value OTRO', () => {
      expect(Patient.schema.path('gender').enumValues).toEqual(GENDERS_LIST);

      for (const gender of GENDERS_LIST) {
        const err = new Patient({ gender }).validateSync(['gender']);
        expect(err).toBeUndefined();
      }

      const err = new Patient({ gender: 'OTRO' }).validateSync(['gender']);
      expect(err?.errors?.gender).toBeDefined();
    });
  });
});
