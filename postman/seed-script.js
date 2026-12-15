/**
 * Postman Post-response (Tests) Script — Clínica Vitalis Remote Database Seed (Demo)
 *
 * Populates an AWS-deployed or local backend exclusively through the REST API using
 * an existing admin account (configured via Postman Environment/Vault variables):
 *   - 5 Patients (including María González: maria.gonzalez@email.com)
 *   - 3 Practitioners (1 Cardiología: roberto.gomez@vitalis.com + 2 Pediatría)
 *   - 33 Weekly schedule blocks (Mon-Sat across 3 consultorios)
 *   - 6 Past attended appointments with clinical encounters, vitals, and SOAP notes
 *   - 7 Future booked appointments + 2 cancelled appointments
 *   - 12 Medical problems across the 5 patients
 *
 * Postman variables (configured in Environment or Postman Vault):
 *   - baseUrl         : Base URL of the backend (e.g. https://api.tudominio.com)
 *   - adminEmail      : Existing admin email (required)
 *   - adminPassword   : Existing admin password (required)
 *   - demoPassword    : Password (min 8 chars) for patients & practitioners (default: Password123!)
 *
 * Optional overrides:
 *   - seedPatientEmail, seedPatientDni
 *   - seedCardioEmail, seedCardioLicense
 *   - seedPedia1Email, seedPedia1License
 *   - seedPedia2Email, seedPedia2License
 */

(async function runRemoteSeed() {
  const keepAlive = setInterval(() => {}, 250);
  const summary = {
    admin: null,
    adminToken: null,
    patients: [],
    practitioners: [],
    schedules: { created: 0, existing: 0 },
    pastAppointments: [],
    futureAppointments: [],
    cancelledAppointments: [],
    encounters: [],
    problems: { created: 0, existing: 0 }
  };

  // ---------------------------------------------------------------------------
  // Postman variable & HTTP helpers
  // ---------------------------------------------------------------------------
  const getVar = async (key) => {
    if (pm.vault && typeof pm.vault.get === 'function') {
      try {
        const vaultVal = await pm.vault.get(key);
        if (vaultVal !== undefined && vaultVal !== null && String(vaultVal).trim() !== '') {
          return String(vaultVal).trim();
        }
      } catch (_) {
        // Vault access from scripts may be disabled; fall back to Postman variables.
      }
    }

    const val =
      pm.environment.get(key) ??
      pm.collectionVariables.get(key) ??
      pm.variables.get(key);

    if (val === undefined || val === null) {
      return '';
    }
    return String(val).trim();
  };

  const requireVar = async (key) => {
    const val = await getVar(key);
    if (!val) {
      throw new Error(
        `Missing required Postman variable "${key}". Configure it in your Environment (Current Value) or Postman Vault.`
      );
    }
    return val;
  };

  const sendRequestAsync = (options) =>
    new Promise((resolve, reject) => {
      pm.sendRequest(options, (err, res) => {
        if (err) {
          return reject(err);
        }
        let json = null;
        try {
          json = res.json();
        } catch (_) {
          json = null;
        }
        resolve({ status: res.code, json, text: res.text() });
      });
    });

  const apiRequest = async ({ baseUrl, method, path, token, body }) => {
    const headers = { Accept: 'application/json' };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const req = {
      url: `${baseUrl}${path}`,
      method,
      header: headers
    };

    if (body !== undefined) {
      req.body = {
        mode: 'raw',
        raw: JSON.stringify(body)
      };
    }

    return sendRequestAsync(req);
  };

  const assertStatus = (res, expectedStatuses, context) => {
    if (!expectedStatuses.includes(res.status)) {
      const serverMsg = res.json?.message || res.text || 'Unknown error';
      throw new Error(`${context} failed with HTTP ${res.status}: ${serverMsg}`);
    }
    return res;
  };

  // ---------------------------------------------------------------------------
  // Date helpers
  // ---------------------------------------------------------------------------
  const toUtcMidnight = (date) =>
    new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 0, 0, 0, 0));

  const formatDateIso = (date) => new Date(date).toISOString().slice(0, 10);

  /**
   * Moves forward or backward by `workingDaysOffset` working days (Monday-Saturday),
   * skipping Sundays (day 0).
   */
  const getWorkingDateOffset = (fromDate, workingDaysOffset) => {
    const candidate = toUtcMidnight(fromDate);
    const step = workingDaysOffset >= 0 ? 1 : -1;
    let remaining = Math.abs(workingDaysOffset);

    while (remaining > 0) {
      candidate.setUTCDate(candidate.getUTCDate() + step);
      if (candidate.getUTCDay() !== 0) {
        remaining -= 1;
      }
    }

    if (candidate.getUTCDay() === 0) {
      candidate.setUTCDate(candidate.getUTCDate() + step);
    }

    return candidate;
  };

  const buildCandidateSlots = (preferredSlot) => {
    const fallbackSlots = [
      { startTime: '09:00', endTime: '09:30' },
      { startTime: '09:30', endTime: '10:00' },
      { startTime: '10:00', endTime: '10:30' },
      { startTime: '10:30', endTime: '11:00' },
      { startTime: '11:00', endTime: '11:30' },
      { startTime: '11:30', endTime: '12:00' },
      { startTime: '15:00', endTime: '15:30' },
      { startTime: '15:30', endTime: '16:00' },
      { startTime: '16:00', endTime: '16:30' }
    ];
    return [
      preferredSlot,
      ...fallbackSlots.filter((s) => s.startTime !== preferredSlot.startTime)
    ];
  };

  // ---------------------------------------------------------------------------
  // Main execution
  // ---------------------------------------------------------------------------
  try {
    // 0. Resolve configuration & demo credentials
    const rawBaseUrl = await requireVar('baseUrl');
    const baseUrl = rawBaseUrl.replace(/\/+$/, '');
    const adminEmail = (await requireVar('adminEmail')).toLowerCase();
    const adminPassword = await requireVar('adminPassword');
    const demoPassword = (await getVar('demoPassword')) || 'Password123!';

    if (demoPassword.length < 8) {
      throw new Error('Variable "demoPassword" must be at least 8 characters long.');
    }

    const demoPatientDefs = [
      {
        key: 'maria',
        email: ((await getVar('seedPatientEmail')) || 'maria.gonzalez@email.com').toLowerCase(),
        password: demoPassword,
        dni: (await getVar('seedPatientDni')) || '34567890',
        firstName: 'María',
        lastName: 'González',
        birthDate: '1990-05-14',
        gender: 'F',
        phone: '+54 261 555-0142',
        address: 'Av. San Martín 1250, Mendoza'
      },
      {
        key: 'juan',
        email: 'juan.perez@email.com',
        password: demoPassword,
        dni: '36123456',
        firstName: 'Juan',
        lastName: 'Pérez',
        birthDate: '1988-08-21',
        gender: 'M',
        phone: '+54 261 555-0198',
        address: 'Calle Las Heras 430, Mendoza'
      },
      {
        key: 'lucia',
        email: 'lucia.ramirez@email.com',
        password: demoPassword,
        dni: '48945120',
        firstName: 'Lucía',
        lastName: 'Ramírez',
        birthDate: '2018-09-08',
        gender: 'F',
        phone: '+54 261 555-0215',
        address: 'Av. Belgrano 890, Godoy Cruz'
      },
      {
        key: 'mateo',
        email: 'mateo.silva@email.com',
        password: demoPassword,
        dni: '46789012',
        firstName: 'Mateo',
        lastName: 'Silva',
        birthDate: '2015-04-19',
        gender: 'M',
        phone: '+54 261 555-0274',
        address: 'Paso de los Andes 615, Mendoza'
      },
      {
        key: 'sofia',
        email: 'sofia.morales@email.com',
        password: demoPassword,
        dni: '29456781',
        firstName: 'Sofía',
        lastName: 'Morales',
        birthDate: '1982-01-27',
        gender: 'F',
        phone: '+54 261 555-0331',
        address: 'Av. España 1420, Mendoza'
      }
    ];

    const demoPractitionerDefs = [
      {
        key: 'cardio',
        email: ((await getVar('seedCardioEmail')) || 'roberto.gomez@vitalis.com').toLowerCase(),
        password: demoPassword,
        licenseNumber: (await getVar('seedCardioLicense')) || 'MP-11421',
        firstName: 'Roberto',
        lastName: 'Gómez',
        specialties: ['Cardiología'],
        office: 'Consultorio 201',
        weekdayBlocks: [
          { startTime: '08:00', endTime: '12:00', slotDurationMinutes: 30 },
          { startTime: '14:00', endTime: '18:00', slotDurationMinutes: 30 }
        ],
        saturdayBlock: { startTime: '09:00', endTime: '13:00', slotDurationMinutes: 30 }
      },
      {
        key: 'pedia1',
        email: ((await getVar('seedPedia1Email')) || 'laura.fernandez@vitalis.com').toLowerCase(),
        password: demoPassword,
        licenseNumber: (await getVar('seedPedia1License')) || 'MP-11875',
        firstName: 'Laura',
        lastName: 'Fernández',
        specialties: ['Pediatría'],
        office: 'Consultorio 202',
        weekdayBlocks: [
          { startTime: '08:30', endTime: '12:30', slotDurationMinutes: 30 },
          { startTime: '15:00', endTime: '19:00', slotDurationMinutes: 30 }
        ],
        saturdayBlock: { startTime: '09:00', endTime: '13:00', slotDurationMinutes: 30 }
      },
      {
        key: 'pedia2',
        email: ((await getVar('seedPedia2Email')) || 'martin.herrera@vitalis.com').toLowerCase(),
        password: demoPassword,
        licenseNumber: (await getVar('seedPedia2License')) || 'MP-11930',
        firstName: 'Martín',
        lastName: 'Herrera',
        specialties: ['Pediatría'],
        office: 'Consultorio 203',
        weekdayBlocks: [
          { startTime: '09:00', endTime: '13:00', slotDurationMinutes: 30 },
          { startTime: '14:30', endTime: '18:30', slotDurationMinutes: 30 }
        ],
        saturdayBlock: { startTime: '09:30', endTime: '12:30', slotDurationMinutes: 30 }
      }
    ];

    // 1. Verify backend health
    const healthRes = await apiRequest({ baseUrl, method: 'GET', path: '/health' });
    assertStatus(healthRes, [200], 'Health check (/health)');
    pm.test('0. Backend is healthy', () => {
      pm.expect(healthRes.status).to.eql(200);
    });

    // 2. Authenticate Admin (uses adminEmail & adminPassword from Postman variables)
    const adminLoginRes = await apiRequest({
      baseUrl,
      method: 'POST',
      path: '/api/v1/auth/login',
      body: { email: adminEmail, password: adminPassword }
    });
    assertStatus(
      adminLoginRes,
      [200],
      `Admin login (${adminEmail}) — verify adminEmail/adminPassword and that the admin exists in DB`
    );

    const adminUser = adminLoginRes.json?.data?.user;
    const adminToken = adminLoginRes.json?.data?.tokens?.accessToken;
    if (!adminToken || adminUser?.role !== 'admin') {
      throw new Error('Authenticated user does not have admin role or accessToken is missing.');
    }
    summary.admin = { email: adminEmail, status: 'authenticated' };
    summary.adminToken = adminToken;

    try {
      pm.environment.set('adminToken', adminToken);
    } catch (_) {}
    try {
      pm.collectionVariables.set('adminToken', adminToken);
    } catch (_) {}
    console.log('Admin accessToken:', adminToken);

    pm.test('1. Admin authenticated successfully', () => {
      pm.expect(adminUser.role).to.eql('admin');
      pm.expect(adminToken).to.be.a('string').and.not.empty;
    });

    // 3. Ensure 5 Demo Patients
    const patientMap = {};

    for (const def of demoPatientDefs) {
      let patientId = null;
      let patientStatus = 'existing';

      const registerPatientRes = await apiRequest({
        baseUrl,
        method: 'POST',
        path: '/api/v1/auth/register',
        body: {
          email: def.email,
          password: def.password,
          dni: def.dni,
          firstName: def.firstName,
          lastName: def.lastName,
          birthDate: def.birthDate,
          gender: def.gender,
          phone: def.phone,
          address: def.address
        }
      });

      if (registerPatientRes.status === 201) {
        patientId = registerPatientRes.json?.data?.user?.patientId;
        patientStatus = 'created';
      } else if (registerPatientRes.status === 409) {
        const patientLoginRes = await apiRequest({
          baseUrl,
          method: 'POST',
          path: '/api/v1/auth/login',
          body: { email: def.email, password: def.password }
        });

        if (patientLoginRes.status === 200) {
          patientId = patientLoginRes.json?.data?.user?.profileId;
        }

        if (!patientId) {
          const lookupPatientRes = await apiRequest({
            baseUrl,
            method: 'GET',
            path: `/api/v1/patients?dni=${encodeURIComponent(def.dni)}&limit=10`,
            token: adminToken
          });
          assertStatus(lookupPatientRes, [200], `Lookup existing patient ${def.dni}`);
          const patients = lookupPatientRes.json?.data || [];
          const match = patients.find((p) => p.dni === def.dni) || patients[0];
          patientId = match?._id;
        }
      } else {
        assertStatus(registerPatientRes, [201, 409], `Register demo patient ${def.email}`);
      }

      if (!patientId) {
        throw new Error(`Unable to resolve patientId for ${def.email}.`);
      }

      const entry = { key: def.key, id: patientId, def, status: patientStatus };
      patientMap[def.key] = entry;
      summary.patients.push({
        id: patientId,
        email: def.email,
        dni: def.dni,
        status: patientStatus
      });
    }

    pm.test('2. 5 Demo patients ensured', () => {
      pm.expect(Object.keys(patientMap)).to.have.lengthOf(5);
    });

    // 4. Ensure 3 Demo Practitioners (1 Cardiología + 2 Pediatría) & obtain their JWTs
    const practitionerMap = {};
    const practitionerEntries = [];

    for (const def of demoPractitionerDefs) {
      let practitionerId = null;
      let status = 'existing';

      const createPractRes = await apiRequest({
        baseUrl,
        method: 'POST',
        path: '/api/v1/practitioners',
        token: adminToken,
        body: {
          email: def.email,
          password: def.password,
          licenseNumber: def.licenseNumber,
          firstName: def.firstName,
          lastName: def.lastName,
          specialties: def.specialties,
          isActive: true
        }
      });

      if (createPractRes.status === 201) {
        practitionerId = createPractRes.json?.data?.practitioner?._id;
        status = 'created';
      } else if (createPractRes.status === 409) {
        const searchRes = await apiRequest({
          baseUrl,
          method: 'GET',
          path: `/api/v1/practitioners?search=${encodeURIComponent(def.licenseNumber)}&limit=20`,
          token: adminToken
        });
        assertStatus(searchRes, [200], `Lookup practitioner ${def.licenseNumber}`);
        let list = searchRes.json?.data || [];
        let found = list.find((p) => p.licenseNumber === def.licenseNumber);

        if (!found) {
          const allRes = await apiRequest({
            baseUrl,
            method: 'GET',
            path: '/api/v1/practitioners?limit=100',
            token: adminToken
          });
          assertStatus(allRes, [200], 'Lookup practitioner fallback list');
          list = allRes.json?.data || [];
          found = list.find(
            (p) =>
              p.licenseNumber === def.licenseNumber ||
              p.userId?.email?.toLowerCase() === def.email
          );
        }

        practitionerId = found?._id;
      } else {
        assertStatus(createPractRes, [201, 409], `Create practitioner ${def.email}`);
      }

      if (!practitionerId) {
        throw new Error(`Unable to resolve practitionerId for ${def.email}.`);
      }

      const practLoginRes = await apiRequest({
        baseUrl,
        method: 'POST',
        path: '/api/v1/auth/login',
        body: { email: def.email, password: def.password }
      });
      assertStatus(
        practLoginRes,
        [200],
        `Practitioner login (${def.email}) — ensure demoPassword matches existing account`
      );
      const practitionerToken = practLoginRes.json?.data?.tokens?.accessToken;
      if (!practitionerToken) {
        throw new Error(`Missing accessToken for practitioner ${def.email}.`);
      }

      const entry = {
        def,
        id: practitionerId,
        token: practitionerToken,
        status
      };
      practitionerMap[def.key] = entry;
      practitionerEntries.push(entry);
      summary.practitioners.push({
        id: practitionerId,
        email: def.email,
        licenseNumber: def.licenseNumber,
        specialties: def.specialties,
        status
      });
    }

    pm.test('3. 3 Demo practitioners ensured and authenticated', () => {
      pm.expect(practitionerEntries).to.have.lengthOf(3);
    });

    // 5. Ensure Weekly Schedules (Monday-Saturday, 11 blocks x 3 = 33 blocks)
    for (const entry of practitionerEntries) {
      const blocks = [];
      for (let dayOfWeek = 1; dayOfWeek <= 5; dayOfWeek += 1) {
        for (const b of entry.def.weekdayBlocks) {
          blocks.push({
            dayOfWeek,
            startTime: b.startTime,
            endTime: b.endTime,
            slotDurationMinutes: b.slotDurationMinutes,
            office: entry.def.office,
            isActive: true
          });
        }
      }
      blocks.push({
        dayOfWeek: 6,
        startTime: entry.def.saturdayBlock.startTime,
        endTime: entry.def.saturdayBlock.endTime,
        slotDurationMinutes: entry.def.saturdayBlock.slotDurationMinutes,
        office: entry.def.office,
        isActive: true
      });

      const bulkRes = await apiRequest({
        baseUrl,
        method: 'POST',
        path: `/api/v1/practitioners/${entry.id}/availability`,
        token: adminToken,
        body: blocks
      });

      if (bulkRes.status === 201) {
        summary.schedules.created += blocks.length;
      } else if (bulkRes.status === 409) {
        for (const block of blocks) {
          const singleRes = await apiRequest({
            baseUrl,
            method: 'POST',
            path: `/api/v1/practitioners/${entry.id}/availability`,
            token: adminToken,
            body: block
          });
          if (singleRes.status === 201) {
            summary.schedules.created += 1;
          } else if (singleRes.status === 409) {
            summary.schedules.existing += 1;
          } else {
            assertStatus(singleRes, [201, 409], `Create schedule block for ${entry.def.email}`);
          }
        }
      } else {
        assertStatus(bulkRes, [201, 409], `Create schedules for ${entry.def.email}`);
      }
    }

    pm.test('4. Weekly schedules (Mon-Sat, 33 blocks) ensured', () => {
      pm.expect(summary.schedules.created + summary.schedules.existing).to.eql(33);
    });

    // 6. Ensure Past Attended Appointments + Clinical Encounters (Vitals & SOAP)
    const now = new Date();
    const todayUtc = toUtcMidnight(now);

    const pastClinicalDefs = [
      {
        patientKey: 'maria',
        practitionerKey: 'cardio',
        workingDaysOffset: -10,
        slot: { startTime: '10:00', endTime: '10:30' },
        reasonForVisit: 'Control cardiológico periódico y evaluación de presión arterial',
        vitals: { systolicBP: 128, diastolicBP: 82, weight: 64.5, temperature: 36.6 },
        soap: {
          subjective:
            'Paciente refiere cefalea leve ocasional por las tardes y consulta para control de rutina.',
          objective:
            'Paciente lúcida, normohidratada. Ruidos cardíacos normofonéticos sin soplos. Murmullo vesicular conservado bilateralmente.',
          assessment: 'Hipertensión arterial leve controlada. Estado clínico general estable.',
          plan: 'Continuar con Enalapril 10 mg cada 24 horas por la mañana. Control de presión arterial 2 veces por semana, dieta hiposódica y caminata de 30 minutos diarios.'
        }
      },
      {
        patientKey: 'maria',
        practitionerKey: 'cardio',
        workingDaysOffset: -3,
        slot: { startTime: '10:30', endTime: '11:00' },
        reasonForVisit: 'Revisión de electrocardiograma y ajuste de seguimiento',
        vitals: { systolicBP: 122, diastolicBP: 78, weight: 64.2, temperature: 36.5 },
        soap: {
          subjective:
            'Refiere buena tolerancia a la medicación y desaparición de la cefalea vespertina.',
          objective:
            'Ritmo sinusal regular a 72 lpm en ECG de 12 derivaciones, sin alteraciones del segmento ST.',
          assessment: 'Respuesta terapéutica favorable. Presión arterial en rango objetivo.',
          plan: 'Mantener esquema actual de Enalapril 10 mg/día y repetir laboratorio de control en 90 días.'
        }
      },
      {
        patientKey: 'juan',
        practitionerKey: 'cardio',
        workingDaysOffset: -6,
        slot: { startTime: '09:00', endTime: '09:30' },
        reasonForVisit: 'Chequeo cardiovascular pre-deportivo anual',
        vitals: { systolicBP: 118, diastolicBP: 76, weight: 78.2, temperature: 36.4 },
        soap: {
          subjective:
            'Paciente asintomático, practica ciclismo 3 veces por semana. Solicita apto físico deportivo.',
          objective:
            'Buena entrada de aire bilateral. Auscultación cardíaca normal, pulsos periféricos simétricos.',
          assessment: 'Examen cardiovascular normal. Apto para actividad física recreativa y competitiva.',
          plan: 'Se emite certificado de aptitud física. Mantener hidratación adecuada y control anual.'
        }
      },
      {
        patientKey: 'lucia',
        practitionerKey: 'pedia1',
        workingDaysOffset: -5,
        slot: { startTime: '09:30', endTime: '10:00' },
        reasonForVisit: 'Control pediátrico anual y revisión de calendario de vacunación',
        vitals: { systolicBP: 98, diastolicBP: 62, weight: 26.4, temperature: 36.5 },
        soap: {
          subjective:
            'Madre refiere buen apetito, sueño regular y adecuado rendimiento escolar. Sin episodios recientes de disnea.',
          objective:
            'Buen desarrollo pondoestatural. Orofaringe normal, murmullo vesicular conservado sin sibilancias.',
          assessment: 'Niña sana con asma leve intermitente actualmente bien controlada.',
          plan: 'Completar refuerzo de calendario escolar. Mantener salbutamol de rescate solo ante broncoespasmo y control en 6 meses.'
        }
      },
      {
        patientKey: 'mateo',
        practitionerKey: 'pedia2',
        workingDaysOffset: -2,
        slot: { startTime: '11:00', endTime: '11:30' },
        reasonForVisit: 'Consulta por odinofagia y registros subfebriles de 48 horas',
        vitals: { systolicBP: 104, diastolicBP: 66, weight: 36.8, temperature: 37.8 },
        soap: {
          subjective:
            'Presenta dolor de garganta al tragar y febrícula de hasta 37.9 °C desde hace dos días, sin tos productiva.',
          objective:
            'Faringe levemente eritematosa sin exudado amigdalino. Sin adenopatías cervicales dolorosas. Otoscopia bilateral normal.',
          assessment: 'Faringoamigdalitis aguda de probable etiología viral.',
          plan: 'Ibuprofeno 10 mg/kg cada 8 horas si fiebre o dolor, abundante hidratación y reposo relativo 48 horas. Pautas de alarma explicadas.'
        }
      },
      {
        patientKey: 'sofia',
        practitionerKey: 'cardio',
        workingDaysOffset: -4,
        slot: { startTime: '11:30', endTime: '12:00' },
        reasonForVisit: 'Evaluación por episodios aislados de palpitaciones y control lipídico',
        vitals: { systolicBP: 134, diastolicBP: 86, weight: 69.0, temperature: 36.5 },
        soap: {
          subjective:
            'Refiere dos episodios breves de palpitaciones en reposo durante la última semana, autolimitados.',
          objective:
            'Normohidratada, frecuencia cardíaca 78 lpm, ruidos normofonéticos. Sin edemas periféricos.',
          assessment: 'Sospecha de arritmia supraventricular paroxística y dislipidemia en seguimiento.',
          plan: 'Solicitar Holter de 24 horas y perfil lipídico completo. Evitar cafeína en exceso y regresar con resultados.'
        }
      }
    ];

    const matchedPastApptIds = new Set();
    const encounterByPatient = {};

    for (const def of pastClinicalDefs) {
      const patient = patientMap[def.patientKey];
      const practitioner = practitionerMap[def.practitionerKey];
      const pastDateStr = formatDateIso(getWorkingDateOffset(now, def.workingDaysOffset));

      // Query existing attended and booked appointments for this patient & practitioner
      const apptsRes = await apiRequest({
        baseUrl,
        method: 'GET',
        path: `/api/v1/appointments?patientId=${patient.id}&practitionerId=${practitioner.id}&limit=50`,
        token: adminToken
      });
      assertStatus(apptsRes, [200], `Query appointments for ${def.patientKey}/${def.practitionerKey}`);

      const allPairAppts = (apptsRes.json?.data || []).sort(
        (a, b) => new Date(b.date) - new Date(a.date)
      );

      let pastAppointment =
        allPairAppts.find(
          (a) => a.status === 'attended' && !matchedPastApptIds.has(String(a._id))
        ) ||
        allPairAppts.find(
          (a) =>
            a.status === 'booked' &&
            formatDateIso(a.date) === pastDateStr &&
            !matchedPastApptIds.has(String(a._id))
        ) ||
        null;

      let pastApptStatus = 'existing';

      if (!pastAppointment) {
        const candidateSlots = buildCandidateSlots(def.slot);
        for (const slot of candidateSlots) {
          const createPastRes = await apiRequest({
            baseUrl,
            method: 'POST',
            path: '/api/v1/appointments',
            token: adminToken,
            body: {
              patientId: patient.id,
              practitionerId: practitioner.id,
              date: pastDateStr,
              startTime: slot.startTime,
              endTime: slot.endTime,
              specialty: practitioner.def.specialties[0],
              office: practitioner.def.office
            }
          });

          if (createPastRes.status === 201) {
            pastAppointment = createPastRes.json?.data;
            pastApptStatus = 'created';
            break;
          }
          if (createPastRes.status !== 409) {
            assertStatus(createPastRes, [201, 409], `Create past appointment for ${def.patientKey}`);
          }
        }
      }

      if (!pastAppointment) {
        throw new Error(`Unable to create or locate past appointment for ${def.patientKey}.`);
      }

      matchedPastApptIds.add(String(pastAppointment._id));
      summary.pastAppointments.push({
        id: pastAppointment._id,
        patient: def.patientKey,
        practitioner: def.practitionerKey,
        date: formatDateIso(pastAppointment.date),
        startTime: pastAppointment.startTime,
        status: pastApptStatus
      });

      // Ensure Clinical Encounter linked to pastAppointment
      const encountersRes = await apiRequest({
        baseUrl,
        method: 'GET',
        path: `/api/v1/encounters?patientId=${patient.id}&limit=50`,
        token: practitioner.token
      });
      assertStatus(encountersRes, [200], `List encounters for ${def.patientKey}`);

      const encountersList = encountersRes.json?.data || [];
      let encounter =
        encountersList.find((enc) => {
          const apptRef = enc.appointmentId?._id || enc.appointmentId;
          return apptRef && String(apptRef) === String(pastAppointment._id);
        }) || null;

      let encounterStatus = 'existing';

      if (!encounter) {
        if (pastAppointment.status !== 'attended') {
          const createEncRes = await apiRequest({
            baseUrl,
            method: 'POST',
            path: '/api/v1/encounters',
            token: practitioner.token,
            body: {
              appointmentId: pastAppointment._id,
              patientId: patient.id,
              practitionerId: practitioner.id,
              reasonForVisit: def.reasonForVisit
            }
          });
          assertStatus(createEncRes, [201], `Create encounter for ${def.patientKey}`);
          encounter = createEncRes.json?.data;
          encounterStatus = 'created';
        } else {
          encounter =
            encountersList.find((enc) => {
              const pracRef = enc.practitionerId?._id || enc.practitionerId;
              return String(pracRef) === String(practitioner.id);
            }) || null;

          if (!encounter) {
            const walkInRes = await apiRequest({
              baseUrl,
              method: 'POST',
              path: '/api/v1/encounters',
              token: practitioner.token,
              body: {
                patientId: patient.id,
                practitionerId: practitioner.id,
                reasonForVisit: def.reasonForVisit
              }
            });
            assertStatus(walkInRes, [201], `Create walk-in encounter for ${def.patientKey}`);
            encounter = walkInRes.json?.data;
            encounterStatus = 'created';
          }
        }
      }

      if (!encounter?.vitals) {
        const vitalsRes = await apiRequest({
          baseUrl,
          method: 'POST',
          path: `/api/v1/encounters/${encounter._id}/vitals`,
          token: practitioner.token,
          body: def.vitals
        });
        assertStatus(vitalsRes, [200], `Record vitals for ${def.patientKey}`);
        encounter = vitalsRes.json?.data || encounter;
      }

      if (!encounter?.soap) {
        const soapRes = await apiRequest({
          baseUrl,
          method: 'POST',
          path: `/api/v1/encounters/${encounter._id}/soap`,
          token: practitioner.token,
          body: def.soap
        });
        assertStatus(soapRes, [200], `Record SOAP note for ${def.patientKey}`);
        encounter = soapRes.json?.data || encounter;
      }

      if (!encounterByPatient[def.patientKey]) {
        encounterByPatient[def.patientKey] = encounter;
      }
      summary.encounters.push({
        id: encounter._id,
        patient: def.patientKey,
        practitioner: def.practitionerKey,
        status: encounterStatus
      });
    }

    pm.test('5. 6 Past attended appointments & encounters (vitals + SOAP) ensured', () => {
      pm.expect(summary.encounters).to.have.lengthOf(6);
    });

    // 7. Ensure 7 Future Booked Appointments + 2 Cancelled Appointments
    const futureAppointmentDefs = [
      {
        patientKey: 'maria',
        practitionerKey: 'cardio',
        workingDaysOffset: 1,
        slot: { startTime: '10:00', endTime: '10:30' }
      },
      {
        patientKey: 'maria',
        practitionerKey: 'cardio',
        workingDaysOffset: 4,
        slot: { startTime: '09:30', endTime: '10:00' }
      },
      {
        patientKey: 'juan',
        practitionerKey: 'cardio',
        workingDaysOffset: 1,
        slot: { startTime: '10:30', endTime: '11:00' }
      },
      {
        patientKey: 'lucia',
        practitionerKey: 'pedia1',
        workingDaysOffset: 1,
        slot: { startTime: '09:00', endTime: '09:30' }
      },
      {
        patientKey: 'lucia',
        practitionerKey: 'pedia2',
        workingDaysOffset: 3,
        slot: { startTime: '15:30', endTime: '16:00' }
      },
      {
        patientKey: 'mateo',
        practitionerKey: 'pedia2',
        workingDaysOffset: 1,
        slot: { startTime: '11:00', endTime: '11:30' }
      },
      {
        patientKey: 'sofia',
        practitionerKey: 'cardio',
        workingDaysOffset: 2,
        slot: { startTime: '11:30', endTime: '12:00' }
      }
    ];

    const matchedFutureApptIds = new Set();

    for (const def of futureAppointmentDefs) {
      const patient = patientMap[def.patientKey];
      const practitioner = practitionerMap[def.practitionerKey];

      const bookedFutureRes = await apiRequest({
        baseUrl,
        method: 'GET',
        path: `/api/v1/appointments?patientId=${patient.id}&practitionerId=${practitioner.id}&status=booked&limit=50`,
        token: adminToken
      });
      assertStatus(bookedFutureRes, [200], `Query future booked appointments for ${def.patientKey}`);

      const futureList = (bookedFutureRes.json?.data || [])
        .filter((a) => new Date(a.date).getTime() >= todayUtc.getTime())
        .sort((a, b) => new Date(a.date) - new Date(b.date));

      let futureAppointment =
        futureList.find((a) => !matchedFutureApptIds.has(String(a._id))) || null;
      let futureStatus = 'existing';

      if (!futureAppointment) {
        const nextDateStr = formatDateIso(getWorkingDateOffset(now, def.workingDaysOffset));
        const candidateSlots = buildCandidateSlots(def.slot);

        for (const slot of candidateSlots) {
          const createFutureRes = await apiRequest({
            baseUrl,
            method: 'POST',
            path: '/api/v1/appointments',
            token: adminToken,
            body: {
              patientId: patient.id,
              practitionerId: practitioner.id,
              date: nextDateStr,
              startTime: slot.startTime,
              endTime: slot.endTime,
              specialty: practitioner.def.specialties[0],
              office: practitioner.def.office
            }
          });

          if (createFutureRes.status === 201) {
            futureAppointment = createFutureRes.json?.data;
            futureStatus = 'created';
            break;
          }
          if (createFutureRes.status !== 409) {
            assertStatus(createFutureRes, [201, 409], `Create future appointment for ${def.patientKey}`);
          }
        }
      }

      if (!futureAppointment) {
        throw new Error(`Unable to create or locate future booked appointment for ${def.patientKey}.`);
      }

      matchedFutureApptIds.add(String(futureAppointment._id));
      summary.futureAppointments.push({
        id: futureAppointment._id,
        patient: def.patientKey,
        practitioner: def.practitionerKey,
        date: formatDateIso(futureAppointment.date),
        startTime: futureAppointment.startTime,
        status: futureStatus
      });
    }

    const cancelledDefs = [
      {
        patientKey: 'juan',
        practitionerKey: 'cardio',
        workingDaysOffset: 3,
        slot: { startTime: '15:00', endTime: '15:30' }
      },
      {
        patientKey: 'mateo',
        practitionerKey: 'pedia1',
        workingDaysOffset: 2,
        slot: { startTime: '16:00', endTime: '16:30' }
      }
    ];

    const matchedCancelledIds = new Set();

    for (const def of cancelledDefs) {
      const patient = patientMap[def.patientKey];
      const practitioner = practitionerMap[def.practitionerKey];

      const cancelledRes = await apiRequest({
        baseUrl,
        method: 'GET',
        path: `/api/v1/appointments?patientId=${patient.id}&practitionerId=${practitioner.id}&status=cancelled&limit=20`,
        token: adminToken
      });
      assertStatus(cancelledRes, [200], `Query cancelled appointments for ${def.patientKey}`);

      let cancelledAppt =
        (cancelledRes.json?.data || []).find((a) => !matchedCancelledIds.has(String(a._id))) || null;
      let cancelStatus = 'existing';

      if (!cancelledAppt) {
        const targetDateStr = formatDateIso(getWorkingDateOffset(now, def.workingDaysOffset));
        const candidateSlots = buildCandidateSlots(def.slot);
        let bookedForCancel = null;

        for (const slot of candidateSlots) {
          const createRes = await apiRequest({
            baseUrl,
            method: 'POST',
            path: '/api/v1/appointments',
            token: adminToken,
            body: {
              patientId: patient.id,
              practitionerId: practitioner.id,
              date: targetDateStr,
              startTime: slot.startTime,
              endTime: slot.endTime,
              specialty: practitioner.def.specialties[0],
              office: practitioner.def.office
            }
          });
          if (createRes.status === 201) {
            bookedForCancel = createRes.json?.data;
            break;
          }
          if (createRes.status !== 409) {
            assertStatus(createRes, [201, 409], `Create appointment to cancel for ${def.patientKey}`);
          }
        }

        if (!bookedForCancel) {
          throw new Error(`Unable to create appointment to cancel for ${def.patientKey}.`);
        }

        const doCancelRes = await apiRequest({
          baseUrl,
          method: 'PATCH',
          path: `/api/v1/appointments/${bookedForCancel._id}/cancel`,
          token: adminToken
        });
        assertStatus(doCancelRes, [200], `Cancel demo appointment for ${def.patientKey}`);
        cancelledAppt = doCancelRes.json?.data || bookedForCancel;
        cancelStatus = 'created';
      }

      matchedCancelledIds.add(String(cancelledAppt._id));
      summary.cancelledAppointments.push({
        id: cancelledAppt._id,
        patient: def.patientKey,
        practitioner: def.practitionerKey,
        date: formatDateIso(cancelledAppt.date),
        startTime: cancelledAppt.startTime,
        status: cancelStatus
      });
    }

    pm.test('6. 7 Future booked & 2 cancelled appointments ensured', () => {
      pm.expect(summary.futureAppointments).to.have.lengthOf(7);
      pm.expect(summary.cancelledAppointments).to.have.lengthOf(2);
    });

    // 8. Ensure Medical Problems (12 diagnoses across 5 patients)
    const problemDefinitionsByPatient = {
      maria: [
        {
          practitionerKey: 'cardio',
          linkEncounter: true,
          title: 'Hipertensión arterial esencial',
          category: 'chronic',
          isActive: true
        },
        {
          practitionerKey: 'cardio',
          linkEncounter: true,
          title: 'Rinitis alérgica estacional',
          category: 'acute',
          isActive: true
        },
        {
          practitionerKey: 'cardio',
          linkEncounter: false,
          title: 'Apendicectomía (antecedente quirúrgico)',
          category: 'history',
          diagnosisDate: '2018-04-10T00:00:00.000Z',
          isActive: false
        }
      ],
      juan: [
        {
          practitionerKey: 'cardio',
          linkEncounter: false,
          title: 'Soplo sistólico funcional en estudio',
          category: 'history',
          diagnosisDate: '2023-07-15T00:00:00.000Z',
          isActive: false
        },
        {
          practitionerKey: 'cardio',
          linkEncounter: true,
          title: 'Tendinitis rotuliana leve',
          category: 'acute',
          isActive: true
        }
      ],
      lucia: [
        {
          practitionerKey: 'pedia1',
          linkEncounter: true,
          title: 'Asma bronquial leve intermitente',
          category: 'chronic',
          isActive: true
        },
        {
          practitionerKey: 'pedia1',
          linkEncounter: false,
          title: 'Otitis media aguda resuelta',
          category: 'history',
          diagnosisDate: '2024-06-20T00:00:00.000Z',
          isActive: false
        }
      ],
      mateo: [
        {
          practitionerKey: 'pedia2',
          linkEncounter: true,
          title: 'Faringoamigdalitis aguda viral',
          category: 'acute',
          isActive: true
        },
        {
          practitionerKey: 'pedia2',
          linkEncounter: false,
          title: 'Alergia alimentaria a frutos secos',
          category: 'chronic',
          diagnosisDate: '2021-09-12T00:00:00.000Z',
          isActive: true
        }
      ],
      sofia: [
        {
          practitionerKey: 'cardio',
          linkEncounter: true,
          title: 'Dislipidemia mixta',
          category: 'chronic',
          isActive: true
        },
        {
          practitionerKey: 'cardio',
          linkEncounter: true,
          title: 'Arritmia supraventricular paroxística',
          category: 'chronic',
          isActive: true
        },
        {
          practitionerKey: 'cardio',
          linkEncounter: false,
          title: 'Colecistectomía laparoscópica',
          category: 'history',
          diagnosisDate: '2021-11-05T00:00:00.000Z',
          isActive: false
        }
      ]
    };

    for (const [patientKey, problems] of Object.entries(problemDefinitionsByPatient)) {
      const patient = patientMap[patientKey];
      const patientEncounter = encounterByPatient[patientKey];

      const existingProblemsRes = await apiRequest({
        baseUrl,
        method: 'GET',
        path: `/api/v1/patients/${patient.id}/medical-problems`,
        token: practitionerEntries[0].token
      });
      assertStatus(existingProblemsRes, [200], `List medical problems for ${patientKey}`);

      const existingTitles = new Set((existingProblemsRes.json?.data || []).map((p) => p.title));

      for (const prob of problems) {
        if (existingTitles.has(prob.title)) {
          summary.problems.existing += 1;
          continue;
        }

        const practitioner = practitionerMap[prob.practitionerKey];
        const payload = {
          practitionerId: practitioner.id,
          title: prob.title,
          category: prob.category,
          diagnosisDate: prob.diagnosisDate || patientEncounter?.date || new Date().toISOString(),
          isActive: prob.isActive
        };
        if (prob.linkEncounter && patientEncounter?._id) {
          payload.encounterId = patientEncounter._id;
        }

        const createProblemRes = await apiRequest({
          baseUrl,
          method: 'POST',
          path: `/api/v1/patients/${patient.id}/medical-problems`,
          token: practitioner.token,
          body: payload
        });
        assertStatus(createProblemRes, [201], `Create medical problem "${prob.title}"`);
        summary.problems.created += 1;
      }
    }

    pm.test('7. 12 Medical problems across 5 patients ensured', () => {
      pm.expect(summary.problems.created + summary.problems.existing).to.eql(12);
    });

    try {
      pm.environment.set('adminToken', adminToken);
    } catch (_) {}
    try {
      pm.collectionVariables.set('adminToken', adminToken);
    } catch (_) {}
    summary.adminToken = adminToken;

    let healthPayload = {};
    try {
      healthPayload = pm.response.json() || {};
    } catch (_) {
      healthPayload = {};
    }
    const responseWithToken = {
      ...healthPayload,
      data: {
        ...(healthPayload.data || {}),
        token: adminToken
      }
    };

    if (pm.visualizer && typeof pm.visualizer.set === 'function') {
      pm.visualizer.set(
        '<pre style="font-family:monospace;font-size:13px;white-space:pre-wrap;word-break:break-all;padding:12px;">{{json}}</pre>',
        { json: JSON.stringify(responseWithToken, null, 4) }
      );
    }

    console.log('=== [Clínica Vitalis] Remote AWS Seed Summary ===');
    console.log(JSON.stringify(summary, null, 2));
  } catch (error) {
    console.error(`[Remote Seed Error] ${error.message}`);
    pm.test('Remote AWS Seed execution', () => {
      pm.expect.fail(error.message);
    });
  } finally {
    clearInterval(keepAlive);
  }
})();
