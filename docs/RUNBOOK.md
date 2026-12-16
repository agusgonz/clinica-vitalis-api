# Operational Runbook — Clínica Vitalis Backend API

**Service:** `clinica-vitalis-api` (Node.js 20+ / Express 4 / MongoDB 7.0 / Firebase Admin SDK)
**Target Topologies:**

- **Production (AWS EC2 + ALB):** Native `systemd` service (`vitalis-backend.service`) or container behind an AWS Application Load Balancer (TLS `:443` terminated at ALB -> HTTP `:3000` on private EC2), backed by a multi-AZ MongoDB Replica Set (`rs0`).
- **Containerized / Local:** Docker Compose stack (`api` + `mongodb`) defined in `docker-compose.yml`.

---

## 1. Service Dependency Architecture

```mermaid
graph TD
    ALB["AWS ALB (:443 HTTPS)"] -->|HTTP :3000| API["clinica-vitalis-api (src/server.js)"]
    API -->|Mongoose Pool| Mongo[("MongoDB Replica Set rs0 (:27017)")]
    API -.->|Async Fire-and-Forget| FCM["Firebase Cloud Messaging API"]
```

| Dependency               | Criticality         | Failure Impact                                                                          | Built-in Mitigation                                                                                          |
| :----------------------- | :------------------ | :-------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------- |
| **MongoDB (`rs0`)**      | Critical            | All authenticated, booking, and EHR endpoints fail (`500`/`503`); `/health` stays `200` | Initial non-blocking reconnect manager (`5s → 30s` backoff with ±20% jitter); Mongoose auto-reconnect        |
| **Firebase Admin (FCM)** | Degraded / Optional | Push alerts are not delivered                                                           | `dispatchNotificationAsync` isolates failures; HTTP responses remain `200`/`201`; invalid tokens auto-pruned |
| **AWS ALB**              | Ingress             | Traffic routing & TLS termination                                                       | `TRUST_PROXY` (`1` or VPC CIDRs) + `keepAliveTimeout=65000ms` / `headersTimeout=66000ms`                     |

---

## 2. Health Checks & Verification Commands

### Shallow Liveness Probe (AWS ALB Target Group & Docker `HEALTHCHECK`)

```bash
curl -fsS http://127.0.0.1:3000/health
```

- **Expected Response (`200 OK`):**
  ```json
  {
    "status": "success",
    "statusCode": 200,
    "message": "Service is healthy",
    "data": {
      "status": "ok",
      "service": "Clinica Vitalis Backend API",
      "uptime": "124s",
      "timestamp": "2026-12-14T18:00:00.000Z"
    }
  }
  ```
- **Design note:** Intentionally avoids querying MongoDB so transient DB elections or pre-`rs.initiate()` boots do not trigger Target Group deregistration storms.

### Deep Readiness Probe (Diagnostics & Monitoring)

```bash
curl -fsS http://127.0.0.1:3000/api/v1/health
```

- Verify `data.database.status === "connected"` (`disconnected`, `connecting`, or `disconnecting` indicate DB issues).

### Environment Pre-flight Validation (Run Before Deploy)

```bash
node -e "import dotenv from 'dotenv'; import { validateEnv } from './src/config/env.js'; const parsed = dotenv.config({ path: '.env', processEnv: {} }).parsed; const r = validateEnv(parsed); console.log(r.success, r.data ?? r.error.format()); if (!r.success) process.exit(1);"
```

---

## 3. Logs, Observability & Privacy Compliance

Logs are written synchronously to **`stdout` / `stderr`** (captured by `journalctl -u vitalis-backend -f` on `systemd`, CloudWatch Logs Agent on EC2, or `docker compose logs -f api`).

### Log Prefixes

- `[HTTP] <ISO> | <METHOD> <SANITIZED_URL> | Status: <CODE> | <DURATION>ms` — `2xx/3xx` go to `stdout`; `4xx/5xx` go to `stderr` (`console.warn`) with sanitized payload.
- `[Database] ...` / `[Database Warning] ...` / `[Database Error] ...` — Mongoose pool lifecycle and `createDBReconnectManager` attempts.
- `[Firebase Error] ...` — Sanitized FCM SDK or delivery failures.
- `[Config Error] ...` — Fail-fast Zod startup rejections (exit code `1`).
- `[Server] ...` / `[Server Error] ...` — Startup banner and `SIGINT`/`SIGTERM` shutdown progress.

### PII / PHI Redaction Policy (Argentine Laws No. 25.326 & No. 26.529)

`src/middlewares/logger.middleware.js` recursively masks 46 sensitive keys (`password`, `token`, `secret`, `authorization`, `dni`, `phone`, `address`, `birthDate`, `reasonForVisit`, `soap`, `vitals`, `diagnosis`, etc.) with `***REDACTED***`. **Never disable `requestLogger` or log raw request bodies directly in controllers.**

---

## 4. Incident Playbooks

### Playbook 1: Process Fails Immediately on Startup (`exit code 1`)

- **Symptom:** Service exits right after launch with `[Config Error] Invalid environment variables:`.
- **Common Causes:**
  1. `NODE_ENV=production` with missing, `<32`-character, identical, or default development `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET`.
  2. Trailing path or invalid scheme in `CORS_ORIGIN` (must be bare origins like `https://app.vitalis.example`, no `/path` or `*` mixed with domains).
  3. Invalid `TRUST_PROXY` token (must be `false`, `true`, integer hop count, `loopback`/`linklocal`/`uniquelocal`, or valid IP/CIDR).
- **Resolution:** Fix `.env` / environment injection, validate with the pre-flight command in Section 2, and restart service.

### Playbook 2: API Up (`/health` 200) but DB Status is `disconnected`

- **Symptom:** `/api/v1/health` shows `database.status: "disconnected"`; logs show `[Database] Scheduling initial MongoDB reconnect attempt #N`.
- **Diagnosis:**
  1. Check MongoDB service / container health (`docker compose ps` or `mongosh --eval "rs.status()"` on DB host).
  2. Verify Security Groups / firewall allow TCP `27017` from the API instance/container.
  3. Confirm `MONGODB_URI` matches the Replica Set name (`?replicaSet=rs0`) and primary/secondary hosts.
- **Resolution:** Once MongoDB or `rs.initiate()` recovers, `createDBReconnectManager` automatically reconnects within ≤30s without restarting the Node.js process.

### Playbook 3: Intermittent `502 Bad Gateway` from AWS ALB

- **Symptom:** ALB access logs show `ELB 502` while Node.js process shows no crash.
- **Diagnosis:**
  1. Check AWS ALB idle timeout (default `60s`). Code sets `server.keepAliveTimeout = 65000` and `server.headersTimeout = 66000` in `src/server.js`. If ALB idle timeout was raised above `60s`, Node's keep-alive must stay at least `5s` higher.
  2. Inspect memory/CPU exhaustion or uncaught synchronous blocks delaying `/health` beyond ALB health check timeout (`5s`).
- **Resolution:** Align ALB idle timeout `<= 60s` (or raise `server.keepAliveTimeout`), verify `GET /health` latency `< 50ms`.

### Playbook 4: `403 CORS` Rejections or Wrong Client IP / Rate-Limit Collisions

- **Symptom:** Legitimate web clients get `403 Origin not allowed by CORS policy`, or all users share the ALB's private IP in `req.ip` (causing shared `429` auth rate limits).
- **Diagnosis & Resolution:**
  1. Compare browser `Origin` header against `CORS_ORIGIN` (comma-separated, exact scheme+host+port, no trailing slash).
  2. Check `TRUST_PROXY`: set `TRUST_PROXY=1` when directly behind AWS ALB, or `TRUST_PROXY=2` behind CloudFront + ALB, or restrict to VPC ALB subnet CIDRs (`10.0.1.0/24,10.0.2.0/24`).
  3. Reload the service so `env.js` and `app.set('trust proxy', ...)` take effect.

### Playbook 5: Push Notifications Not Arriving (FCM)

- **Symptom:** Appointments and SOAP notes return `200`/`201`, but mobile devices receive no push alerts.
- **Diagnosis:**
  1. Search logs for `[Firebase Error]`. If absent, verify `FIREBASE_SERVICE_ACCOUNT_KEY` is non-empty valid single-line JSON (remember `private_key` `\n` escapes).
  2. Confirm whether the event is intentionally suppressed by Phase-15 noise rules: patient self-bookings/self-cancellations and intermediate `/encounters` or `/vitals` calls do not send push alerts; `medical-problems` within 10 minutes of `addSoap` for the same encounter are coalesced.
  3. Verify `user.fcmTokens` is populated (`POST /api/v1/notifications/fcm-token`). Dead tokens (`registration-token-not-registered`) are automatically removed.

---

## 5. Standard Operating Procedures

### Graceful Shutdown & Deployment Restart

On `SIGINT` or `SIGTERM`, `createShutdownHandler` (`src/server.js`) runs in strict order:

1. Closes idle keep-alive sockets (`server.closeIdleConnections()`).
2. Stops accepting new HTTP connections and drains active requests (`server.close()`).
3. Cancels background DB reconnect timers (`stopDBRetry()`).
4. Waits for in-flight FCM dispatches (`flushPendingNotifications()`).
5. Closes Mongoose connection pool (`disconnectDB()`) and exits `0`.

```bash
# Docker Compose restart
docker compose up -d --no-deps --build api

# systemd restart
sudo systemctl restart vitalis-backend
```

### JWT Secret Rotation

1. Note that rotating `JWT_ACCESS_SECRET` immediately invalidates active Access Tokens (15m TTL); rotating `JWT_REFRESH_SECRET` forces re-login for all mobile/web users.
2. Schedule rotation during a low-traffic maintenance window, update secrets in Secrets Manager / `.env`, restart instances, and optionally prune `refresh_tokens` if forcing full session reset.

### Rollback Procedure

```bash
# Container deployment: redeploy previous immutable tag
docker tag clinica-vitalis-api:<previous-tag> clinica-vitalis-api:latest
docker compose up -d --no-deps api

# Git / systemd deployment
git checkout v1.0.0   # or previous known-good release tag
npm ci --omit=dev
sudo systemctl restart vitalis-backend
curl -fsS http://127.0.0.1:3000/api/v1/health
```

### MongoDB Backup & Restore (`Replica Set rs0`)

Run backups against a **secondary** node when possible to minimize primary write lock impact:

```bash
# Point-in-time consistent logical backup with oplog
mongodump \
  --uri="mongodb://<secondary-host>:27017/clinica_vitalis?replicaSet=rs0&readPreference=secondaryPreferred" \
  --oplog \
  --gzip \
  --out="/var/backups/vitalis/$(date -u +%Y%m%dT%H%M%SZ)"

# Restore into target environment (verify target URI before running!)
mongorestore \
  --uri="mongodb://<target-host>:27017/clinica_vitalis" \
  --oplogReplay \
  --gzip \
  --drop \
  /var/backups/vitalis/<timestamp>/clinica_vitalis
```
