**Language:** [English](README.md) | **Español**

# Clínica Vitalis — API Backend de Gestión Clínica e Historia Clínica Electrónica

[![CI](https://github.com/agusgonz/clinica-vitalis-api/actions/workflows/ci.yml/badge.svg)](https://github.com/agusgonz/clinica-vitalis-api/actions/workflows/ci.yml)
![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933?logo=nodedotjs&logoColor=white)
![Express](https://img.shields.io/badge/Express-4.21-000000?logo=express&logoColor=white)
![MongoDB](https://img.shields.io/badge/MongoDB-7.0-47A248?logo=mongodb&logoColor=white)
![OpenAPI](https://img.shields.io/badge/OpenAPI-3.0.0-6BA539?logo=openapiinitiative&logoColor=white)

API REST para la gestión integral de turnos médicos, disponibilidad profesional, Historia Clínica Electrónica (HCE) y notificaciones push sanitizadas. Desarrollada en **Node.js (ESM)**, **Express**, **MongoDB (Mongoose)**, **Zod** y **Firebase Admin SDK**.

---

## Resumen Ejecutivo

Los sistemas ambulatorios de salud enfrentan tres desafíos críticos de ingeniería backend: **evitar reservas duplicadas bajo concurrencia**, **garantizar el aislamiento estricto de datos clínicos sensibles** entre roles (pacientes, profesionales y administrativos) y **operar con resiliencia detrás de balanceadores en la nube** sin filtrar información personal o médica (PII/PHI) en logs o alertas.

**Clínica Vitalis API** resuelve estos puntos mediante:

- **Reserva atómica sin condiciones de carrera:** Garantiza unicidad directamente en el motor de MongoDB mediante un **índice único parcial** (`{ practitionerId, date, startTime }` con `status: 'booked'`), devolviendo `409 Conflict` determinístico ante colisiones simultáneas sin requerir infraestructura externa de locks distribuidos.
- **Privacidad clínica por diseño (Leyes argentinas N.° 25.326 y N.° 26.529):** Anonimizado recursivo de 46 campos sensibles en logs HTTP, query strings y errores (`***REDACTED***`), mitigación anti-IDOR resolviendo identidad desde el JWT verificado y plantillas genéricas para notificaciones push FCM.
- **Preparación para AWS ALB y contenedores:** Sondas separadas _shallow_ (`/health`) y _deep_ (`/api/v1/health`), validación estricta de `trust proxy` (saltos o CIDRs), `keepAliveTimeout` de 65s para superar el idle timeout de 60s de AWS ALB, reconexión inicial con _backoff_ exponencial acotado y _graceful shutdown_ ordenado.

---

## Arquitectura General

```mermaid
graph LR
    Client["Clientes Web y Móvil"] -->|HTTPS| Proxy["AWS ALB / Reverse Proxy"]
    Proxy -->|HTTP :3000| Pipeline["Helmet · CORS Multi-Origen · Logger Anonimizado · Rate Limit"]
    Pipeline --> Auth["JWT Auth + RBAC + Validación Zod"]
    Auth --> Modules["Módulos de Dominio (Auth, Patients, Practitioners, Schedules, Appointments, Clinical, Notifications)"]
    Modules --> Mongo[("MongoDB 7.0 / Replica Set rs0")]
    Modules -.->|Despacho Asíncrono| FCM["Firebase Cloud Messaging"]
```

Para ver los diagramas detallados, modelos de datos y los Registros de Decisiones Arquitectónicas (ADRs 001–007), consultá **[docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)**.
Para sondas operativas, playbooks de incidentes y procedimientos de backup/restore, consultá **[docs/RUNBOOK.md](./docs/RUNBOOK.md)**.

### Stack Tecnológico y Justificación

| Tecnología                   | Rol                | Justificación técnica                                                                                                 |
| :--------------------------- | :----------------- | :-------------------------------------------------------------------------------------------------------------------- |
| **Node.js 20+ (ESM)**        | Runtime            | Módulos ES nativos, `--watch` y `--env-file` integrados, I/O no bloqueante para tráfico REST concurrente              |
| **Express 4**                | Framework HTTP     | Pipeline explícito de middlewares (`helmet`, `cors`, `express-rate-limit`, manejo centralizado de errores)            |
| **MongoDB 7 + Mongoose**     | Persistencia y ODM | Subdocumentos `vitals`/`soap` embebidos en `Encounter` e índices únicos parciales para control de concurrencia        |
| **Zod**                      | Validación         | Esquemas declarativos para entradas HTTP (`body`, `query`, `params`) y validación _fail-fast_ de variables de entorno |
| **JWT + bcrypt**             | Seguridad          | _Access Token_ corto (15m) + rotación de _Refresh Token_ persistido en DB (7d) con revocación inmediata en logout     |
| **Firebase Admin SDK**       | Push Notifications | Cliente oficial FCM multicast con limpieza automática de tokens muertos, coalescencia y despacho no bloqueante        |
| **OpenAPI 3.0 / Swagger UI** | Contrato API       | Documentación interactiva en `/api/docs` verificada 1:1 contra rutas Express y esquemas Zod en tests                  |
| **Jest + Supertest**         | Testing            | 16 suites unitarias, de integración, concurrencia, contrato OpenAPI y resiliencia AWS con umbral ≥80% de cobertura    |

---

## Inicio Rápido

### Opción A: Stack Completo con Docker (Recomendada)

Requiere únicamente **Docker** y **Docker Compose**:

```bash
# 1. Levantar MongoDB 7.0 + API en contenedores
docker compose up -d --build

# 2. Poblar dataset de demostración (admin, 3 médicos, 3 pacientes, agendas, turnos y encuentros SOAP)
docker compose exec api npm run seed:demo
```

_(Atajo equivalente con `make`: `make up && make seed-demo`)_

Una vez iniciado:

- **Swagger UI:** http://localhost:3000/api/docs
- **Health Check Ligero:** http://localhost:3000/health
- **Health Check Detallado:** http://localhost:3000/api/v1/health

Credenciales demo creadas por `npm run seed:demo`:

- **Admin:** `admin@vitalis.example` / `ChangeMeDev123!`
- **Profesional:** `roberto.gomez@vitalis.example` / `DemoPass123!`
- **Paciente:** `maria.gonzalez@vitalis.example` / `DemoPass123!`

### Opción B: Node.js Local + MongoDB en Docker

Requiere **Node.js >= 20.6** y **Docker**:

```bash
cp .env.example .env && npm install
npm run docker:db:up && npm run seed:demo
npm run dev
```

_(Para aprovisionar únicamente la cuenta administrativa inicial sin datos demo, ejecutá `npm run seed` en lugar de `npm run seed:demo`.)_

---

## Variables de Entorno

| Variable                       | Valor por defecto (`.env.example`)               |  Obligatoria en Prod  | Descripción                                                              |
| :----------------------------- | :----------------------------------------------- | :-------------------: | :----------------------------------------------------------------------- |
| `HOST`                         | `0.0.0.0`                                        |      Recomendada      | Interfaz de red de escucha HTTP                                          |
| `PORT`                         | `3000`                                           |      Recomendada      | Puerto HTTP (`0`–`65535`)                                                |
| `NODE_ENV`                     | `development`                                    |   Sí (`production`)   | Entorno de ejecución (`development`, `production`, `test`)               |
| `TRUST_PROXY`                  | `false`                                          | Tras ALB (`1` / CIDR) | Configuración `trust proxy` de Express (saltos, booleano, preset o CIDR) |
| `MONGODB_URI`                  | `mongodb://localhost:27017/clinica_vitalis`      |          Sí           | URI de MongoDB o Replica Set `rs0`                                       |
| `MONGODB_URI_TEST`             | `mongodb://localhost:27017/clinica_vitalis_test` |          No           | Base aislada para tests (debe terminar en `*_test`)                      |
| `CORS_ORIGIN`                  | `*`                                              |          Sí           | `"*"` o lista separada por comas de orígenes HTTP/HTTPS                  |
| `JWT_ACCESS_SECRET`            | `vitalis_dev_access_secret_key_2026`             |  **Sí (≥32 chars)**   | Clave de firma para Access JWT (prohibido usar valor dev en prod)        |
| `JWT_ACCESS_EXPIRES_IN`        | `15m`                                            |          No           | Tiempo de expiración del Access Token                                    |
| `JWT_REFRESH_SECRET`           | `vitalis_dev_refresh_secret_key_2026`            |  **Sí (≥32 chars)**   | Clave de firma para Refresh JWT (debe diferir de Access en prod)         |
| `JWT_REFRESH_EXPIRES_IN`       | `7d`                                             |          No           | Tiempo de expiración del Refresh Token                                   |
| `INITIAL_ADMIN_EMAIL`          | `admin@vitalis.example`                          |    Para CLI `seed`    | Email del admin inicial para `npm run seed` / `seed:demo`                |
| `INITIAL_ADMIN_PASSWORD`       | `ChangeMeDev123!`                                |    Para CLI `seed`    | Contraseña del admin inicial (mínimo 8 caracteres)                       |
| `FIREBASE_SERVICE_ACCOUNT_KEY` | _(vacío)_                                        |       Opcional        | JSON minificado en una línea de la cuenta de servicio Firebase           |
| `DEMO_USER_PASSWORD`           | `DemoPass123!`                                   |          No           | Contraseña para usuarios demo de `seed:demo`                             |

---

## Resumen de Módulos y Endpoints

Prefijo base `/api/v1` (32 endpoints REST verificados contra [src/docs/swagger.json](./src/docs/swagger.json)):

- **Health:** `GET /health` (sonda ligera ALB), `GET /api/v1/health` (estado de conectividad MongoDB)
- **Auth:** `POST /auth/register`, `POST /auth/login`, `POST /auth/refresh`, `POST /auth/logout`, `GET /auth/me`
- **Patients:** `POST /patients`, `GET /patients`, `GET /patients/:id`, `PUT /patients/:id`, `GET /patients/me/medical-history` (solo lectura estricto)
- **Practitioners:** `POST /practitioners`, `GET /practitioners`, `GET /practitioners/:id`, `PUT /practitioners/:id`, `GET /practitioners/me/appointments`
- **Availability:** `POST /practitioners/:id/availability`, `GET /practitioners/:id/availability`, `GET /availability`
- **Appointments:** `POST /appointments` (reserva atómica), `GET /appointments/my`, `GET /appointments`, `PATCH /appointments/:id`, `PATCH /appointments/:id/cancel`
- **Clinical (HCE):** `POST /encounters`, `GET /encounters`, `POST /encounters/:id/vitals`, `POST /encounters/:id/soap`, `POST /patients/:id/medical-problems`, `GET /patients/:id/medical-problems`
- **Notifications:** `POST /notifications/fcm-token`, `DELETE /notifications/fcm-token`

---

## Testing y CI/CD

Las pruebas corren en serie (`maxWorkers: 1`) sobre una base aislada `*_test` forzada por `tests/setup/env.setup.js`.

```bash
# Ejecutar linter y verificación de formato
npm run lint
npm run format:check

# Ejecutar suite completa de pruebas (requiere MongoDB activo para bloques de integración)
npm test

# Auditar cobertura V8 (umbral >= 80% en lógica global, servicios, middlewares y utilidades)
npm run test:coverage

# Ejecutar suites de preparación AWS EC2 / ALB y sondas de salud
npm run test:aws
```

El pipeline de CI en [`.github/workflows/ci.yml`](./.github/workflows/ci.yml) valida automáticamente en cada `push` y `pull_request` sobre `main`: ESLint, Prettier, esquema `.env.example`, suite completa con cobertura contra `mongo:7.0` y compilación de la imagen Docker.

---

## Trade-offs y Lecciones Aprendidas

1. **Índice Único Parcial vs. Lock Distribuido (Redis):**
   Delegar la prevención de doble reserva al índice único parcial de MongoDB (`{ practitionerId: 1, date: 1, startTime: 1 }` con `partialFilterExpression: { status: 'booked' }`) evitó sumar Redis solo para locks distribuidos. _Aprendizaje:_ `partialFilterExpression` en MongoDB no admite operadores negativos como `$ne`, por lo que filtrar explícitamente por `{ status: 'booked' }` fue clave para permitir reprogramar horarios liberados tras una cancelación.
2. **Subdocumentos Embebidos vs. Colecciones Normalizadas en HCE:**
   `vitals` y `soap` se embeben dentro de `Encounter` para lecturas/escrituras atómicas de cada consulta, mientras que `MedicalProblem` vive en su propia colección para consultar antecedentes crónicos a lo largo del tiempo.
3. **Arranque Resiliente y Efectos Secundarios No Bloqueantes:**
   Acoplar el arranque HTTP a la disponibilidad inicial de MongoDB provocaba reinicios en bucle cuando un Replica Set aún no ejecutaba `rs.initiate()`. Desacoplar `connectDB()` con _backoff_ exponencial (`5s → 30s`) y aislar FCM detrás de `dispatchNotificationAsync` + `flushPendingNotifications()` evitó que fallos transitorios de red o de Firebase degraden la API clínica.
4. **Alineación de Keep-Alive con AWS ALB:**
   El `keepAliveTimeout` por defecto de Node.js (5s) compite con el _idle timeout_ de 60s de AWS ALB generando errores `502 Bad Gateway` intermitentes. Elevar `keepAliveTimeout` a `65000 ms` y `headersTimeout` a `66000 ms` eliminó esa condición de carrera.

---

## Índice de Documentación

| Documento | Descripción |
| :--- | :--- |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Arquitectura modular en capas, máquina de estados, ADRs (`ADR-001`–`ADR-007`) y controles de seguridad. |
| [`docs/RUNBOOK.md`](docs/RUNBOOK.md) | Sondas de salud, política de redacción PHI, playbooks de incidentes y respaldos MongoDB. |
| [`postman/README.md`](postman/README.md) | Guía de seeding idempotente vía HTTP con Postman para despliegues remotos/AWS. |

### Repositorios Relacionados

| Componente | Repositorio | Stack |
| :--- | :--- | :--- |
| **App Cliente** | [`agusgonz/clinica-vitalis-front`](https://github.com/agusgonz/clinica-vitalis-front) | Flutter, Material 3, SQLite + AES-256, FCM |
| **API Backend REST (Este Repo)** | [`agusgonz/clinica-vitalis-api`](https://github.com/agusgonz/clinica-vitalis-api) | Node.js, Express 4, MongoDB 7, Zod, JWT |
| **Infraestructura AWS** | [`agusgonz/clinica-vitalis-tf`](https://github.com/agusgonz/clinica-vitalis-tf) | Terraform, Packer Golden AMIs, VPC Multi-AZ, ALB |

---

## Licencia y Uso

© 2026 agusgonz — All rights reserved. Published for portfolio review only; no permission is granted to copy, modify, or redistribute without explicit authorization.
