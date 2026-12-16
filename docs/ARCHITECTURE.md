# Backend Architecture & Engineering Decisions — Clínica Vitalis

This document describes the software architecture, domain boundaries, data persistence model, security controls, and key engineering trade-offs of the **Clínica Vitalis Backend REST API**.

> **Regulatory & Privacy Context:** The system handles Protected Health Information (PHI) and Personally Identifiable Information (PII) under Argentine data protection and patient rights regulations (**Law No. 25.326** on Personal Data Protection and **Law No. 26.529** on Patient Rights). Log redaction, strict role-based isolation, anti-IDOR ownership checks, and privacy-preserving push notification payloads are treated as first-class architectural invariants.

---

## 1. High-Level Architecture

The service follows a **Feature-Based Modular Layered Architecture** built on Node.js (native ES Modules) and Express.js, backed by MongoDB (Mongoose ODM), declarative Zod validation, and asynchronous Firebase Cloud Messaging (FCM) dispatch.

```mermaid
graph TD
    Client["Clients (Flutter Mobile / Web)"] -->|HTTPS JSON| ALB["AWS ALB / Reverse Proxy"]
    ALB -->|HTTP :3000| App["Express App (src/app.js)"]

    subgraph Middlewares ["Cross-Cutting Middleware Pipeline"]
        Helmet["Security Headers (Helmet)"]
        CORS["Multi-Origin CORS Guard"]
        Logger["HTTP Request Logger (PII/PHI Redacted)"]
        RateLimit["Auth Rate Limiter"]
        AuthGuard["JWT Bearer Guard (authenticate)"]
        RBAC["Role-Based Access Control (authorizeRoles)"]
        ZodVal["Declarative Zod Validator"]
    end

    App --> Helmet --> CORS --> Logger --> RateLimit --> AuthGuard --> RBAC --> ZodVal

    subgraph Modules ["Domain Modules (src/modules/)"]
        HealthMod["health/ (Deep & Shallow Probes)"]
        AuthMod["auth/ (JWT Issue, Refresh Rotation, Logout)"]
        PatientsMod["patients/ (Registry, Unique National ID)"]
        PractitionersMod["practitioners/ (Licenses, Specialties, Own Schedule)"]
        SchedulesMod["schedules/ (Availability Windows & Slot Generator)"]
        AppointmentsMod["appointments/ (Atomic Booking, Cancellation, Grid)"]
        ClinicalMod["clinical/ (Encounters, Vitals, SOAP, Medical Problems)"]
        NotificationsMod["notifications/ (FCM Token Lifecycle & Async Push)"]
    end

    ZodVal --> Modules

    subgraph Persistence ["Persistence & External Services"]
        MongooseODM["Mongoose ODM & Indexes"]
        MongoCluster[("MongoDB Replica Set (rs0)")]
        FCM["Firebase Cloud Messaging (Non-blocking)"]
    end

    Modules --> MongooseODM --> MongoCluster
    NotificationsMod -.->|Async Background Dispatch| FCM

    subgraph OutputPipes ["Uniform Response & Error Handling"]
        ApiResponse["ApiResponse Envelope (200, 201)"]
        ErrorHandler["Centralized Error Middleware (ApiError)"]
    end

    Modules --> ApiResponse
    Middlewares -.-> ErrorHandler
    Modules -.-> ErrorHandler
```

---

## 2. Layered Responsibility & Dependency Direction

Each domain module under `src/modules/<domain>/` enforces strict separation of concerns:

| Layer                | File Pattern      | Responsibility                                                            | Constraints                                     |
| :------------------- | :---------------- | :------------------------------------------------------------------------ | :---------------------------------------------- |
| **Routing**          | `*.routes.js`     | Wires HTTP methods/paths to middleware guards and controllers             | No business logic or DB queries                 |
| **Validation**       | `*.schema.js`     | Declarative Zod schemas for `body`, `query`, and `params`                 | Rejects malformed inputs before controllers run |
| **Presentation**     | `*.controller.js` | Parses validated HTTP input, invokes service layer, returns `ApiResponse` | Express-aware only; delegates business rules    |
| **Domain / Service** | `*.service.js`    | Pure business rules, anti-IDOR resolution, concurrency error mapping      | Framework-agnostic (never touches `req`/`res`)  |
| **Persistence**      | `*.model.js`      | Mongoose schemas, hooks, partial/compound indexes, instance methods       | Enforces storage-level invariants               |

---

## 3. Repository Layout

```text
src/
├── app.js                         # Express factory: security headers, trust proxy, /health, CORS, Swagger, /api/v1
├── server.js                      # Process bootstrap: DB connect/retry manager, ALB timeouts, graceful shutdown
├── config/
│   ├── cors.js                    # Comma-separated origin parser and 403 policy enforcement
│   ├── db.js                      # Mongoose lifecycle hooks and single-flight exponential backoff manager
│   ├── env.js                     # Fail-fast Zod validation for environment variables
│   └── firebase.js                # Idempotent Firebase Admin SDK initialization and sanitized error logging
├── constants/                     # Shared domain enums (roles, appointmentStatus, genders, problemCategories)
├── docs/
│   └── swagger.json               # OpenAPI 3.0.0 contract served at /api/docs
├── middlewares/
│   ├── auth.middleware.js         # Bearer JWT verification and active-user projection
│   ├── error.middleware.js        # Centralized error normalization (ApiError) and stack suppression in prod
│   ├── logger.middleware.js       # HTTP logger with recursive 46-key PII/PHI redaction
│   ├── rateLimit.middleware.js    # Brute-force protection on authentication routes
│   ├── rbac.middleware.js         # Role authorization & clinical mutation prohibition guard
│   └── validate.middleware.js     # Zod request validation wrapper
├── modules/
│   ├── appointments/
│   ├── auth/
│   ├── clinical/
│   ├── health/
│   ├── notifications/
│   ├── patients/
│   ├── practitioners/
│   └── schedules/
├── routes/
│   └── index.js                   # Versioned API router mounted at /api/v1
├── scripts/
│   └── seed.js                    # Idempotent initial admin user provisioning CLI
└── utils/
    ├── apiError.js                # Operational HTTP error class
    ├── apiResponse.js             # Standardized response envelope
    └── jwt.js                     # Access & Refresh JWT sign/verify helpers
```

---

## 4. Appointment State Machine & Concurrency Control

```mermaid
stateDiagram-v2
    [*] --> booked: POST /api/v1/appointments (Partial Unique Index Lock)
    booked --> cancelled: PATCH /api/v1/appointments/:id/cancel (Patient / Practitioner / Admin)
    booked --> attended: POST /api/v1/encounters (Practitioner starts clinical encounter)
    cancelled --> [*]
    attended --> [*]
```

When two concurrent requests attempt to book the exact same practitioner, date, and `startTime`, MongoDB enforces atomicity via a **partial unique index** on `{ practitionerId: 1, date: 1, startTime: 1 }` with `partialFilterExpression: { status: 'booked' }`. The winning request persists `booked`; the colliding request catches MongoDB duplicate key error `11000` and translates it to `409 Conflict`. Once an appointment transitions to `cancelled`, the slot is immediately eligible for re-booking without deleting historical records.

---

## 5. Architectural Decision Records (ADRs)

### ADR-001: Unified `User` Collection with Polymorphic `profileId` Reference

- **Decision:** Store authentication credentials, roles (`patient`, `practitioner`, `admin`), account status, and FCM device tokens in a single `users` collection, linked via `profileModel` + `profileId` (`refPath`) to domain-specific collections (`patients`, `practitioners`).
- **Rationale:** Centralizes credential hashing (`bcrypt`), RBAC checks, and token revocation in one place while keeping clinical/demographic schemas decoupled.

### ADR-002: Short-Lived Access JWT + Database-Persisted Refresh Token Rotation

- **Decision:** Issue 15-minute Access JWTs paired with 7-day Refresh Tokens persisted in `refresh_tokens` (with MongoDB TTL index) and rotated on every `/api/v1/auth/refresh` call.
- **Rationale:** Limits exposure if an access token is intercepted and supports immediate session revocation on `/logout` or compromise.
- **Trade-off (Mobile Offline Mode):** Refresh token rotation requires live MongoDB connectivity. Offline re-entry in mobile clients is decoupled via local device authentication (biometrics/PIN over encrypted local cache), resuming `/auth/refresh` once connectivity returns.

### ADR-003: MongoDB Partial Unique Index Instead of Distributed Locks (Redis)

- **Decision:** Enforce double-booking prevention at the storage engine level using a partial unique index rather than introducing Redis (`Redlock`) for distributed mutexes.
- **Rationale:** Guarantees physical consistency even under concurrent app instances while eliminating an extra stateful infrastructure dependency to operate and monitor.
- **Note on MongoDB `partialFilterExpression`:** MongoDB does not support negative operators (`$ne`, `$nin`) in partial index filters, so the index targets `{ status: 'booked' }` explicitly.

### ADR-004: Embedded `FormVitals` and `FormSoap` Subdocuments Inside `Encounter`

- **Decision:** Embed `vitals` and `soap` as subdocuments inside `encounters` instead of separate normalized collections, while keeping `medical_problems` as its own collection.
- **Rationale:** Vital signs and SOAP progress notes belong exclusively to a single outpatient visit and are retrieved atomically with the encounter. Chronic and historical medical problems span multiple encounters across time and therefore live in `medical_problems` indexed by `patientId`.

### ADR-005: Non-Blocking Asynchronous FCM Dispatch with Coalescing & Privacy-Safe Templates

- **Decision:** Fire push notifications via `dispatchNotificationAsync` without `await`ing them in HTTP controllers, track in-flight promises for graceful shutdown (`flushPendingNotifications()`), suppress patient self-notifications, and coalesce clinical updates (`soap` + `medical-problems`) within a 10-minute window (`CLINICAL_COALESCE_WINDOW_MS`).
- **Rationale:** Third-party FCM latency or outages must never degrade clinical/appointment API availability or fail valid HTTP transactions. Notification text strictly uses generic templates (never diagnoses, medications, or vital values) to comply with Laws 25.326 and 26.529.

### ADR-006: Resilient Startup & AWS ALB Compatibility

- **Decision:**
  1. Expose two health endpoints: shallow `GET /health` (zero DB dependency, for AWS ALB Target Group probes) and deep `GET /api/v1/health` (reports Mongoose readiness).
  2. Never exit the process if MongoDB is unavailable at boot (e.g., before `rs.initiate()` on a fresh Replica Set); instead, start `createDBReconnectManager` with single-flight bounded exponential backoff (`5s -> 10s -> 20s -> 30s` with ±20% jitter).
  3. Set `server.keepAliveTimeout = 65000` and `server.headersTimeout = 66000` to outlive AWS ALB's default 60-second idle timeout and prevent intermittent `502 Bad Gateway` races.

### ADR-007: Strict Fail-Fast Environment Validation & Production Secret Guard

- **Decision:** Validate all environment variables at module load with Zod (`src/config/env.js`), exiting immediately (`process.exit(1)`) on invalid configuration. In `NODE_ENV=production`, `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` must be explicitly configured (≥32 characters) and must not fall back to development defaults.
- **Rationale:** Prevents silent misconfiguration (malformed `CORS_ORIGIN`, invalid `TRUST_PROXY` hop/CIDR, or weak default signing keys) in production deployments.

---

## 6. Security & Data Protection Controls

- **Password Hashing:** `bcrypt` (10 salt rounds) via Mongoose `pre('save')` hook; `password` and `fcmTokens` are excluded from `toJSON` serialization and default queries (`select: false`).
- **RBAC & Anti-IDOR:**
  - `authenticate` verifies the JWT signature and checks active user status in MongoDB.
  - `authorizeRoles(...roles)` enforces endpoint-level role access (`admin`, `practitioner`, `patient`).
  - `forbidClinicalMutation` blocks `patient` and `admin` roles from mutating clinical encounters, vitals, SOAP notes, or diagnoses.
  - Patient-facing endpoints (`/appointments/my`, `/patients/me/medical-history`) and practitioner schedule endpoints (`/practitioners/me/appointments`) derive ownership exclusively from the verified JWT identity (`req.user`), preventing Insecure Direct Object Reference (IDOR) tampering.
- **PII/PHI Log Redaction:** `logger.middleware.js` recursively scrubs 46 sensitive keys (credentials, national ID, phone, address, SOAP fields, vitals, diagnoses) across URL query strings, error payloads, and stack logs, replacing values with `***REDACTED***`.
- **HTTP Hardening:** `helmet` security headers, bounded JSON/URL-encoded body sizes (`100kb`), strict multi-origin CORS validation, and rate limiting on authentication endpoints.
