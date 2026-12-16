**Language:** **English** | [Español](README.es.md)

# Clínica Vitalis — Healthcare & EHR Backend API

[![CI](https://github.com/agusgonz/clinica-vitalis-api/actions/workflows/ci.yml/badge.svg)](https://github.com/agusgonz/clinica-vitalis-api/actions/workflows/ci.yml)
![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933?logo=nodedotjs&logoColor=white)
![Express](https://img.shields.io/badge/Express-4.21-000000?logo=express&logoColor=white)
![MongoDB](https://img.shields.io/badge/MongoDB-7.0-47A248?logo=mongodb&logoColor=white)
![OpenAPI](https://img.shields.io/badge/OpenAPI-3.0.0-6BA539?logo=openapiinitiative&logoColor=white)

Backend REST API for outpatient clinic operations, atomic appointment scheduling, Electronic Health Records (EHR), and privacy-safe push notifications. Built with **Node.js (ESM)**, **Express**, **MongoDB (Mongoose)**, **Zod**, and **Firebase Admin SDK**.

---

## Executive Summary

Outpatient clinics face three recurring backend engineering challenges: **preventing concurrent double-bookings** on popular time slots, **enforcing strict isolation of sensitive medical records** across roles (patients, practitioners, administrators), and **operating reliably behind cloud load balancers** without leaking Protected Health Information (PHI) in logs or notifications.

**Clínica Vitalis API** solves these with:

- **Zero-race-condition booking:** Enforces single-booking guarantees directly inside MongoDB via a conditional **partial unique index** (`{ practitionerId, date, startTime }` where `status: 'booked'`), turning concurrent booking collisions into deterministic `409 Conflict` responses without external distributed locks.
- **Clinical privacy by design (Argentine Laws No. 25.326 & No. 26.529):** Recursive 46-key PII/PHI redaction across HTTP, URL query, and unhandled error logs (`***REDACTED***`), strict anti-IDOR ownership resolution from verified JWT claims, and generic privacy-safe FCM push templates.
- **Cloud & AWS ALB readiness:** Separate shallow (`/health`) and deep (`/api/v1/health`) probes, configurable `trust proxy` hop/CIDR validation, `keepAliveTimeout` tuned above AWS ALB's 60s idle timeout, bounded exponential backoff on initial DB startup, and ordered graceful shutdown draining HTTP sockets, DB retries, and in-flight push tasks.

---

## Architecture Overview

```mermaid
graph LR
    Client["Web & Mobile Clients"] -->|HTTPS| Proxy["AWS ALB / Reverse Proxy"]
    Proxy -->|HTTP :3000| Pipeline["Helmet · Multi-Origin CORS · Redacted Logger · Rate Limit"]
    Pipeline --> Auth["JWT Auth + RBAC + Zod Validation"]
    Auth --> Modules["Domain Modules (Auth, Patients, Practitioners, Schedules, Appointments, Clinical, Notifications)"]
    Modules --> Mongo[("MongoDB 7.0 / Replica Set rs0")]
    Modules -.->|Non-blocking Async| FCM["Firebase Cloud Messaging"]
```

For full component diagrams, data models, and Architectural Decision Records (ADRs 001–007), see **[docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)**.
For production troubleshooting, probes, playbooks, and backup/restore procedures, see **[docs/RUNBOOK.md](./docs/RUNBOOK.md)**.

### Tech Stack & Justification

| Technology                   | Role               | Why it was chosen                                                                                                     |
| :--------------------------- | :----------------- | :-------------------------------------------------------------------------------------------------------------------- |
| **Node.js 20+ (ESM)**        | Runtime            | Native ES modules, built-in `--watch` & `--env-file` for DX, non-blocking I/O for concurrent API traffic              |
| **Express 4**                | HTTP Framework     | Lightweight, explicit middleware pipeline (`helmet`, `cors`, `express-rate-limit`, centralized error handling)        |
| **MongoDB 7 + Mongoose**     | Persistence & ODM  | Natural fit for embedded `vitals`/`soap` subdocuments inside `Encounter` and partial unique indexes for concurrency   |
| **Zod**                      | Schema Validation  | Declarative validation for HTTP inputs (`body`, `query`, `params`) and fail-fast startup environment checks           |
| **JWT + bcrypt**             | Auth & Hashing     | Short-lived Access JWTs (15m) + DB-persisted Refresh Token rotation (7d) with immediate revocation on logout          |
| **Firebase Admin SDK**       | Push Notifications | Official FCM multicast client with dead-token cleanup, coalescing, and non-blocking background dispatch               |
| **OpenAPI 3.0 / Swagger UI** | API Contract       | Interactive API explorer at `/api/docs` verified 1:1 against mounted Express routes and Zod schemas in tests          |
| **Jest + Supertest**         | Testing            | 16 unit, integration, concurrency, OpenAPI contract, and AWS resilience suites with 80%+ enforced coverage thresholds |

---

## Quick Start

### Option A: Full Docker Stack (Recommended)

Requires only **Docker** and **Docker Compose**:

```bash
# 1. Start MongoDB 7.0 + API container
docker compose up -d --build

# 2. Populate realistic demo dataset (admin, 3 practitioners, 3 patients, schedules, appointments & SOAP encounters)
docker compose exec api npm run seed:demo
```

_(Equivalent shortcuts with `make`: `make up && make seed-demo`)_

Once running:

- **Swagger UI:** http://localhost:3000/api/docs
- **Shallow Health Check:** http://localhost:3000/health
- **Deep Health Check:** http://localhost:3000/api/v1/health

Demo credentials seeded by `npm run seed:demo`:

- **Admin:** `admin@vitalis.example` / `ChangeMeDev123!`
- **Practitioner:** `roberto.gomez@vitalis.example` / `DemoPass123!`
- **Patient:** `maria.gonzalez@vitalis.example` / `DemoPass123!`

### Option B: Local Node.js + Dockerized MongoDB

Requires **Node.js >= 20.6** and **Docker**:

```bash
cp .env.example .env && npm install
npm run docker:db:up && npm run seed:demo
npm run dev
```

_(To provision only the admin account without demo clinical records, run `npm run seed` instead of `npm run seed:demo`.)_

---

## Environment Variables

| Variable                       | Default (`.env.example`)                         |    Required in Prod     | Description                                                         |
| :----------------------------- | :----------------------------------------------- | :---------------------: | :------------------------------------------------------------------ |
| `HOST`                         | `0.0.0.0`                                        |       Recommended       | Network interface binding address                                   |
| `PORT`                         | `3000`                                           |       Recommended       | HTTP listening port (`0`–`65535`)                                   |
| `NODE_ENV`                     | `development`                                    |   Yes (`production`)    | Runtime mode (`development`, `production`, `test`)                  |
| `TRUST_PROXY`                  | `false`                                          | Behind ALB (`1` / CIDR) | Express `trust proxy` hop count, boolean, preset, or IP/CIDR list   |
| `MONGODB_URI`                  | `mongodb://localhost:27017/clinica_vitalis`      |           Yes           | MongoDB single-node or Replica Set `rs0` URI                        |
| `MONGODB_URI_TEST`             | `mongodb://localhost:27017/clinica_vitalis_test` |           No            | Isolated test database URI (enforced `*_test` suffix)               |
| `CORS_ORIGIN`                  | `*`                                              |           Yes           | `"*"` or comma-separated bare HTTP/HTTPS origins                    |
| `JWT_ACCESS_SECRET`            | `vitalis_dev_access_secret_key_2026`             |   **Yes (≥32 chars)**   | Access JWT signing secret (must override dev default in prod)       |
| `JWT_ACCESS_EXPIRES_IN`        | `15m`                                            |           No            | Access token TTL                                                    |
| `JWT_REFRESH_SECRET`           | `vitalis_dev_refresh_secret_key_2026`            |   **Yes (≥32 chars)**   | Refresh JWT signing secret (must differ from access secret in prod) |
| `JWT_REFRESH_EXPIRES_IN`       | `7d`                                             |           No            | Refresh token TTL                                                   |
| `INITIAL_ADMIN_EMAIL`          | `admin@vitalis.example`                          |     For `seed` CLI      | Initial admin email used by `npm run seed` / `seed:demo`            |
| `INITIAL_ADMIN_PASSWORD`       | `ChangeMeDev123!`                                |     For `seed` CLI      | Initial admin password (min 8 chars)                                |
| `FIREBASE_SERVICE_ACCOUNT_KEY` | _(empty)_                                        |        Optional         | Single-line minified Firebase service account JSON for FCM          |
| `DEMO_USER_PASSWORD`           | `DemoPass123!`                                   |           No            | Password assigned to demo patients/practitioners in `seed:demo`     |

---

## API Modules & Endpoints Summary

Base URL: `/api/v1` (32 REST endpoints verified against [src/docs/swagger.json](./src/docs/swagger.json)):

- **Health:** `GET /health` (ALB shallow probe), `GET /api/v1/health` (DB connectivity status)
- **Auth:** `POST /auth/register`, `POST /auth/login`, `POST /auth/refresh`, `POST /auth/logout`, `GET /auth/me`
- **Patients:** `POST /patients`, `GET /patients`, `GET /patients/:id`, `PUT /patients/:id`, `GET /patients/me/medical-history` (strict read-only)
- **Practitioners:** `POST /practitioners`, `GET /practitioners`, `GET /practitioners/:id`, `PUT /practitioners/:id`, `GET /practitioners/me/appointments`
- **Availability:** `POST /practitioners/:id/availability`, `GET /practitioners/:id/availability`, `GET /availability`
- **Appointments:** `POST /appointments` (atomic booking), `GET /appointments/my`, `GET /appointments`, `PATCH /appointments/:id`, `PATCH /appointments/:id/cancel`
- **Clinical (EHR):** `POST /encounters`, `GET /encounters`, `POST /encounters/:id/vitals`, `POST /encounters/:id/soap`, `POST /patients/:id/medical-problems`, `GET /patients/:id/medical-problems`
- **Notifications:** `POST /notifications/fcm-token`, `DELETE /notifications/fcm-token`

---

## Testing & CI/CD

Tests run serially (`maxWorkers: 1`) against an isolated `*_test` database enforced by `tests/setup/env.setup.js`.

```bash
# Run linter & formatting checks
npm run lint
npm run format:check

# Run full test suite (requires MongoDB running for DB integration blocks)
npm test

# Run tests with V8 coverage enforcement (>= 80% global, services, middlewares, utils)
npm run test:coverage

# Run AWS deployment readiness & health probe suites
npm run test:aws
```

CI runs automatically on every push and pull request to `main` via [`.github/workflows/ci.yml`](./.github/workflows/ci.yml) with a `mongo:7.0` service container and Docker image build verification.

---

## Trade-offs & Lessons Learned

1. **Partial Unique Index vs. Distributed Lock (Redis):**
   Delegating double-booking protection to MongoDB's partial unique index (`{ practitionerId: 1, date: 1, startTime: 1 }` with `partialFilterExpression: { status: 'booked' }`) removed the operational cost of running Redis for mutexes. _Lesson learned:_ MongoDB `partialFilterExpression` does not support `$ne` operators, so targeting `{ status: 'booked' }` directly was essential so `cancelled` appointments never block future re-bookings.
2. **Embedded Subdocuments vs. Normalized Collections in EHR:**
   `vitals` and `soap` are embedded inside `Encounter` for single-query atomic clinical reads/writes, whereas `MedicalProblem` lives in its own collection so chronic conditions remain queryable across visits.
3. **Resilient Boot & Non-Blocking Side Effects:**
   Coupling HTTP startup to initial MongoDB availability caused container/EC2 crash loops when a Replica Set had not yet run `rs.initiate()`. Decoupling `connectDB()` with a single-flight exponential backoff loop (`5s → 30s`) and isolating FCM behind `dispatchNotificationAsync` + `flushPendingNotifications()` made API availability independent of transient DB or push-provider outages.
4. **ALB Keep-Alive Alignment:**
   Node's default 5-second `keepAliveTimeout` can race against AWS ALB's 60-second idle timeout and produce intermittent `502 Bad Gateway` errors. Raising `keepAliveTimeout` to `65000 ms` and `headersTimeout` to `66000 ms` eliminated that race condition.

---

## Documentation Index

| Document | Description |
| :--- | :--- |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Modular layered architecture, state machine, ADRs (`ADR-001`–`ADR-007`), and security controls. |
| [`docs/RUNBOOK.md`](docs/RUNBOOK.md) | Liveness/readiness probes, PHI redaction policy, incident playbooks, and MongoDB backup/restore. |
| [`postman/README.md`](postman/README.md) | Idempotent HTTP seeding guide via Postman for remote/AWS deployments. |

### Related Repositories

| Component | Repository | Stack |
| :--- | :--- | :--- |
| **Client App** | [`agusgonz/clinica-vitalis-front`](https://github.com/agusgonz/clinica-vitalis-front) | Flutter, Material 3, SQLite + AES-256, FCM |
| **Backend REST API (This Repo)** | [`agusgonz/clinica-vitalis-api`](https://github.com/agusgonz/clinica-vitalis-api) | Node.js, Express 4, MongoDB 7, Zod, JWT |
| **AWS Infrastructure** | [`agusgonz/clinica-vitalis-tf`](https://github.com/agusgonz/clinica-vitalis-tf) | Terraform, Packer Golden AMIs, Multi-AZ VPC, ALB |

---

## License & Usage

© 2026 agusgonz — All rights reserved. Published for portfolio review only; no permission is granted to copy, modify, or redistribute without explicit authorization.
