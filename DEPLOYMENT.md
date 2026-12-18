# KT IMPEX — SaaS Production Deployment Guide

Full production deployment guide for the **backend & background workers** (Railway) and **frontend** (Vercel).

---

## Prerequisites

| Tool | Version | Notes |
|------|---------|-------|
| Node.js | ≥ 20 LTS | Node 20 LTS recommended. |
| MariaDB | ≥ 10.6 | Railway MariaDB plugin or managed cloud DB |
| Redis | ≥ 7 | Required for sessions, caching, and BullMQ queue processing |
| npm | ≥ 9 | Node package manager |

---

## 1. Database Migrations

Migrations are automated, versioned, and protected by database locks.

### Running Migrations

```bash
# Apply all pending migrations
npm run migrate

# Check migration status
npm run migrate:status
```

On Railway, configure **Pre-deploy Command** under service settings:
```bash
npm run migrate
```
This guarantees migrations run exactly once per deploy before new replicas receive traffic.

---

## 2. Backend — Railway Deployment

You can deploy the backend in one of two modes:

### Mode A: Single Service (Simple)
Set `RUN_WORKER_IN_PROCESS=true`. The BullMQ queue processor, scheduled crons, and Express API all run inside the main process.

1. **Deploy from GitHub repo**:
   - **Root directory**: `/` (project root)
   - **Build command**: `npm install`
   - **Pre-deploy command**: `npm run migrate`
   - **Start command**: `npm start`
2. **Add Plugins**:
   - Railway MariaDB plugin
   - Railway Redis plugin

### Mode B: Scalable Multi-Service (Recommended for High Load)
Run stateless API replicas and a dedicated background worker:

1. **API Service (x N replicas)**:
   - **Start command**: `npm start`
   - **Env var**: `RUN_WORKER_IN_PROCESS=false`
2. **Worker Service (x 1 replica)**:
   - **Start command**: `npm run worker`
   - Consumes BullMQ jobs (`whatsapp`, `maintenance`) and executes recurring schedulers.

---

## 3. Required Environment Variables (Railway)

```env
NODE_ENV=production
PORT=5000

# Database — from Railway MariaDB plugin
DB_HOST=<from Railway plugin>
DB_PORT=3306
DB_USER=<from Railway plugin>
DB_PASSWORD=<from Railway plugin>
DB_NAME=kt_impex
DB_POOL_SIZE=10

# Auth (CRITICAL: must be at least 32 characters in production)
JWT_SECRET=<generate: openssl rand -hex 32>
JWT_EXPIRES_IN=8h
PASSWORD_MIN_LENGTH=8

# Cache & Queues — from Railway Redis plugin
REDIS_URL=<from Railway Redis plugin>
CACHE_ENABLED=true

# AI Agent Keys
AGENT_PROVIDER=gemini
GEMINI_API_KEY=<your Gemini API key>

# CORS — Approved frontend origins (comma-separated list)
ALLOWED_ORIGINS=https://kt-impex.vercel.app

# Frontend URL (used in password reset links)
FRONTEND_URL=https://kt-impex.vercel.app

# Workers
RUN_WORKER_IN_PROCESS=true

# Reverse Proxy (Railway sits behind 1 reverse proxy)
TRUST_PROXY=1

# Rate Limits (optional, defaults provided)
RATE_LIMIT_GLOBAL=500
RATE_LIMIT_AUTH=10

# Logging
LOG_LEVEL=info
```

---

## 4. Health Checks & Probes

Railway provides health checks for zero-downtime rolling deploys:

| Probe | Endpoint | Purpose |
|---|---|---|
| **Liveness Check** | `/health` | Returns HTTP 200 `{ status: "ok", uptime: ... }` |
| **Readiness Check** | `/ready` | Tests connectivity to MariaDB and Redis. Returns HTTP 200 when ready, HTTP 503 if dependencies are down. |

Configure Railway service **Healthcheck Path**: `/ready`

---

## 5. Frontend — Vercel Deployment

1. **Import repo** on [vercel.com](https://vercel.com)
2. Set **Root Directory** to `frontend`
3. **Framework preset**: Vite
4. **Environment Variables**:
   ```env
   VITE_API_URL=https://your-backend.up.railway.app
   ```
5. Deploy.

---

## 6. WhatsApp Cloud API Webhooks (Multi-Tenant)

1. In Meta App Dashboard, set Webhook Callback URL:
   `https://your-backend.up.railway.app/api/whatsapp/webhook`
2. Configure global fallback env vars (`WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`), or configure per-organization WhatsApp credentials inside **⚙ Workspace → Branding & Tax** (`organizations.whatsapp_phone_number_id`, `whatsapp_verify_token`, `whatsapp_token_enc`).
3. Inbound messages are verified, routed by `metadata.phone_number_id` into the owning tenant context, deduplicated using Redis, and queued via BullMQ.

---

## 7. Automated DB Backups, Audit Trail & Load Testing

- **Automated Backups**: Schedule `npm run backup` daily via cron or Railway cron job (`scripts/backup-db.mjs` writes gzipped dumps into `backups/` and prunes files older than `BACKUP_RETENTION_DAYS=14`).
- **Tenant Data Export & Audit Logs**: Org owners/admins can inspect `audit_logs` and export full tenant JSON datasets from **⚙ Workspace → 🧾 Audit & Export** (`GET /api/saas/export`).
- **Load Testing**: Run `k6 run -e BASE_URL=https://your-api -e AUTH_TOKEN=<jwt> tests/load/k6-erp-smoke.js`.
