export const REDACTED_VALUE = '***REDACTED***';

export const SENSITIVE_FIELDS = [
  'password',
  'contraseña',
  'token',
  'secret',
  'authorization',
  'cookie',
  'dni',
  'telefono',
  'phone',
  'direccion',
  'address',
  'fechanacimiento',
  'birthdate',
  'motivo',
  'reason',
  'reasonforvisit',
  'soap',
  'vitals',
  'historial',
  'history',
  'clinicalhistory',
  'medicalhistory',
  'medicalproblems',
  'prescriptions',
  'subjetivo',
  'subjective',
  'objetivo',
  'objective',
  'apreciacion',
  'assessment',
  'plan',
  'presion',
  'pressure',
  'systolic',
  'systolicbp',
  'diastolic',
  'diastolicbp',
  'peso',
  'weight',
  'temperatura',
  'temperature',
  'titulo',
  'title',
  'diagnostico',
  'diagnosis',
  'diagnosisdate'
];

export const isSensitiveKey = (key) => {
  if (typeof key !== 'string') return false;
  const normalizedKey = key.toLowerCase();
  return SENSITIVE_FIELDS.some((field) => normalizedKey.includes(field));
};

export const sanitizeData = (data) => {
  if (!data || typeof data !== 'object') return data;

  if (data instanceof Date) {
    return data.toISOString();
  }

  if (Array.isArray(data)) {
    return data.map(sanitizeData);
  }

  const sanitized = { ...data };
  for (const key of Object.keys(sanitized)) {
    if (isSensitiveKey(key)) {
      sanitized[key] = REDACTED_VALUE;
    } else if (sanitized[key] && typeof sanitized[key] === 'object') {
      sanitized[key] = sanitizeData(sanitized[key]);
    }
  }
  return sanitized;
};

export const sanitizeUrl = (rawUrl) => {
  if (!rawUrl || typeof rawUrl !== 'string') return rawUrl;

  const queryIndex = rawUrl.indexOf('?');
  if (queryIndex === -1) return rawUrl;

  const pathname = rawUrl.slice(0, queryIndex);
  const queryString = rawUrl.slice(queryIndex + 1);
  if (!queryString) return rawUrl;

  const sanitizedParams = queryString
    .split('&')
    .map((pair) => {
      const eqIndex = pair.indexOf('=');
      const rawKey = eqIndex === -1 ? pair : pair.slice(0, eqIndex);
      let decodedKey;
      try {
        decodedKey = decodeURIComponent(rawKey);
      } catch {
        decodedKey = rawKey;
      }

      if (isSensitiveKey(decodedKey)) {
        return `${rawKey}=${REDACTED_VALUE}`;
      }
      return pair;
    })
    .join('&');

  return `${pathname}?${sanitizedParams}`;
};

const SENSITIVE_TEXT_PATTERN = new RegExp(
  `((?:${SENSITIVE_FIELDS.join('|')})[\\w]*\\s*[:=]\\s*)("[^"]*"|'[^']*'|[^\\s,;}\\]]+)`,
  'gi'
);

export const sanitizeLogText = (text) => {
  if (!text || typeof text !== 'string') return text;
  return text.replace(SENSITIVE_TEXT_PATTERN, `$1${REDACTED_VALUE}`);
};

export const requestLogger = (req, res, next) => {
  const start = Date.now();
  const { method, originalUrl } = req;

  res.on('finish', () => {
    const duration = Date.now() - start;
    const statusCode = res.statusCode;
    const logInfo = {
      timestamp: new Date().toISOString(),
      method,
      url: sanitizeUrl(originalUrl),
      statusCode,
      duration: `${duration}ms`
    };

    if (req.body && typeof req.body === 'object' && Object.keys(req.body).length > 0) {
      logInfo.body = sanitizeData(req.body);
    }

    const logMessage = `[HTTP] ${logInfo.timestamp} | ${logInfo.method} ${logInfo.url} | Status: ${logInfo.statusCode} | ${logInfo.duration}`;

    if (statusCode >= 400) {
      console.warn(logMessage, logInfo.body ? `| Payload: ${JSON.stringify(logInfo.body)}` : '');
    } else {
      console.log(logMessage);
    }
  });

  next();
};
