# KT Impex — Textile-Native Multi-Tenant ERP & Quotation Platform

> A domain-specific, multi-tenant B2B Textile Wholesale ERP built around **Bales → Thans (Rolls) → Meterage**, dealer quotation workflows, automated stock-speed intelligence, WhatsApp Cloud API enquiry automation, and a multi-agent AI operations coordinator.

---

## 1. Problem Statement

B2B textile wholesalers (e.g., Birgunj, Surat, Kathmandu, and regional fabric distribution hubs) do not operate like standard discrete-goods retailers. In day-to-day textile trading:

1. **Inventory enters in Bales and leaves in Meters:** Wholesalers purchase factory **bales** (`bales`) containing multiple fabric rolls (**thans**), each with distinct fabric type, color, design, GSM, and cut length (`meter_length`). Sales and quotations happen by the meter from specific thans, leaving odd remnants and partial rolls.
2. **Silent Capital Lockup in Dead Stock:** Without roll-level velocity tracking, slow-moving colors or prints sit unnoticed in warehouse racks for 60–90+ days while fresh capital keeps buying the wrong categories.
3. **High-Friction Dealer Enquiries & Quoting:** Dealers message on WhatsApp asking for live rates, available meterage, and roll photos, while back-office teams manually copy prices into spreadsheets and forget to reserve or deduct stock when quotes convert.
4. **Credit & Collection Blind Spots:** Wholesale retailers buy on mixed payment patterns (`advance`, `on_delivery`, `credit_good`, `credit_slow`, `risky`), creating receivables aging risk if sales, margins, and outstanding balances aren't tied directly to dispatch and payment records.
5. **Generic ERPs Require Heavy Customization:** Horizontal platforms like **Odoo**, **Zoho Inventory/Books**, or **Tally** model generic SKUs and units — forcing textile businesses into expensive custom modules just to handle bale-to-than breakdown, GSM/design attributes, per-meter margin replay, and textile dealer quoting.

---

## 2. What This Platform Solves (That Generic ERPs Don't Have Out of the Box)

| Capability | Generic ERPs (Odoo / Zoho / Tally) | This Textile-Native ERP |
|---|---|---|
| **Bale → Than Inventory Hierarchy** | Generic units/lots requiring custom BOM or variant hacks | Native **Bale Intake → Multi-Than Breakdown** with `than_code`, `fabric_type`, `color`, `design`, `gsm`, `meter_length`, `warehouse_location`, and atomic `inventory_movements` ledger |
| **Per-Meter Margin & Cost Replay** | Average/FIFO SKU costing loses roll-level margin variance | `cost_per_meter_at_sale` snapshot + MariaDB trigger `trg_transaction_margin_before_insert` computes true realized margin per meter & discount |
| **Automatic Dead-Stock Velocity** | Manual slow-moving stock reports | Real-time `movement_speed` classifier (`new`, `fast`, `medium`, `slow`, `dead`) updated on stock-out by DB trigger + configurable dead-stock threshold (`app_settings`) + BullMQ recalculation |
| **Quote-to-Stock Automation** | Multi-step manual SO → Delivery → Stock move setup | Draft → Sent → Accepted/Declined quotation lifecycle; accepting a quotation triggers `trg_quotation_accepted_stock_deduct` to deduct than meters, log `stock_out`, and record the transaction |
| **Dealer Portal + WhatsApp Bot** | Requires third-party plugins & custom webhooks | Built-in **Dealer Cockpit** (quotations, receivables aging, pending orders, ageing stock, dispatch status) + **WhatsApp Cloud API** bot with intent parsing, photo lookup, and AI fallback |
| **Multi-Agent AI Operations Boss** | Basic single chatbot add-ons (usually read-only) | **Coordinator Boss Agent** + domain specialists (`inventory`, `quotation`, `product`, `retailer`, `warehouse`, `sales`, `supplier`, `customer`) backed by **50 tenant-scoped action tools** via SSE streaming |
| **Multi-Tenant SaaS Isolation** | Single-company DB or heavy multi-company config | Shared-schema `organization_id` isolation across all tables, `AsyncLocalStorage` tenant context, `t:{orgId}:` Redis key partitioning, and cross-tenant IDOR protection |

---

## 3. Architecture Overview

```text
React 19 + Vite SPA (Vercel / Local)
        │  JWT (org_id, role) + REST + SSE
        ▼
Express 5 API Server (Node.js ESM)
  ├── tenantMiddleware (AsyncLocalStorage org context)
  ├── checkPermission (RBAC: owner, admin, staff, dealer, user)
  ├── cacheMiddleware (Redis keys partitioned by t:{orgId}:)
  ├── AI Agent Runner (Coordinator + Specialists, Gemini / OpenAI-compatible Groq)
  └── BullMQ Producer ──► Redis ──► Background Worker (backend/worker.js)
        │
        ▼
MariaDB (19 tables + triggers, composite (organization_id, ...) unique keys)
```

### Technology Stack

| Layer | Implementation |
|---|---|
| **Backend** | Node.js (ESM), Express 5, Zod config validation, Pino structured logging |
| **Database** | MariaDB (`mariadb` pool), versioned migrations in `backend/migrations/` |
| **Cache & Queues** | Redis (`ioredis` / `redis`) + BullMQ background worker (`backend/worker.js`) |
| **Authentication & RBAC** | `bcrypt` password hashing, `jsonwebtoken` (HS256 with `org_id` & `role`), `checkPermission()` + `scopeGuard` |
| **AI Agents** | `@google/generative-ai` (Gemini) & `openai` SDK (OpenAI / Groq compatible), SSE streaming, DB + Redis `agent_memories` |
| **Frontend** | React 19, Vite 8, Axios, CSS (`theme.css` + `App.css`) |
| **Messaging** | Meta WhatsApp Cloud API (`/webhooks/whatsapp`, `/api/whatsapp`) |
| **Testing & CI** | Node built-in test runner (`node --test`), 18 suites / 83 tests, GitHub Actions CI (`.github/workflows/ci.yml`) |

---

## 4. Role-Based Portals

### Admin / Owner Portal (`role: 'owner' | 'admin'`)
1. **Operations** (`OperationsDashboard`) — Inventory KPIs, stock cost vs. retail value, unrealized margin, category movement, retailer/supplier signals, live than search.
2. **Dead Stock** (`DeadStockAnalytics`) — 60+ day idle capital analysis, configurable dead-stock threshold, warehouse clearance visibility.
3. **Analytics** (`AnalyticsDashboard`) — Monthly P&L, payment aging, margin per supplier & retailer, best/worst performing bales, dead stock by location.
4. **Record Sale** (`SaleRecorder`) — Direct sale against a than with live stock validation, discount handling, margin calculation, and retailer balance update.
5. **Retailers** (`RetailerManager`) — Retailer profiles, payment patterns, preferred categories/segments, outstanding balances, and WhatsApp mapping.
6. **Suppliers** (`SupplierManager`) — Supplier & factory intelligence (`quality_rating`, `delay_frequency`, `trend_alignment`, return issues, soft-delete).
7. **Bale Intake** (`BaleManager`) — Register incoming factory bales and split them atomically into multiple thans with `cost_per_meter`, `selling_price`, `gsm`, and rack location.
8. **Quotation Requests** (`QuotationHistory`) — Review all dealer quotations, inspect line items/GST, accept (auto-deducting stock) or decline with reason.
9. **Manage Products** (`AdminProductManager`) — Master textile catalogue CRUD across categories (`Suiting`, `Shirting`, `Dress Material`, `Furnishing`, `Denim`, `Knitwear`, `Cotton`, `Synthetic`, `Printed`).
10. **AI Agents** (`AgentChat`) — SSE-streaming Coordinator Boss Agent & domain specialists executing real read and write operations.

### Dealer Portal (`role: 'staff' | 'dealer' | 'user'`)
1. **Dashboard** (`DealerDashboard`) — Personal KPIs, revenue/conversion summary, quick cockpit access, and dealer AI assistant.
2. **Register Dealer / Customer** (`CustomerForm`) — Customer onboarding with validation.
3. **Create Quotation** (`QuotationForm`) — Multi-item fabric quotation builder with live price & GST breakdown.
4. **My Quotations** (`QuotationHistory`) — Dealer-scoped quotation tracking and download/review.
5. **Receivables Ageing**, **Pending Orders**, **Ageing Stock**, **Dispatch Status** — Real-time dealer cockpit powered by `/api/dealers/cockpit/*`.

---

## 5. Multi-Agent AI System

- **Coordinator Runner** (`backend/agents/runner/coordinatorRunner.js`): Acts as the orchestrator with direct access to all **50 tenant-scoped tools** plus `invoke_specialist_agent` to delegate domain tasks (`inventory`, `sales`, `quotation`, `product`, `retailer`, `warehouse`, `supplier`, `customer`).
- **Mutation & Read Capabilities**: Add/update/delete products, accept/decline/create quotations, intake bales & break down thans, adjust than stock with movement logs, create/update customers & suppliers, manage user roles/activity, and query sales/margin/dead-stock analytics.
- **Persistent Scoped Memory**: Project/domain/user memories stored in MariaDB `agent_memories` partitioned by `organization_id` and cached in Redis.

---

## 6. Database Schema & Migrations

Managed via `backend/migrations/runner.js`:
- `001_baseline.sql` — Core tables (`users`, `suppliers`, `customers`, `retailers`, `products`, `bales`, `thans`, `quotations`, `quotation_items`, `transactions`, `inventory_movements`, `orders`, `dispatches`, `invoices`, `payments`, `app_settings`, `password_resets`, `retailer_embeddings`) and triggers (`trg_transaction_margin_before_insert`, `trg_update_movement_speed_after_stock_out`, `trg_quotation_accepted_stock_deduct`).
- `002_agent_memories.sql` & `003_import_memory_files.js` — Stateless database persistence for AI agent memories.
- `004_multitenancy.js` — `organizations` and `organization_members` tables, `organization_id` across all business tables, composite tenant-scoped unique indexes, and tenant-aware triggers.

---

## 7. Key API Endpoints

| Domain | Endpoints |
|---|---|
| **Auth** | `POST /api/auth/signup`, `POST /api/auth/login`, `POST /api/auth/forgot-password`, `POST /api/auth/reset-password` |
| **Products** | `GET/POST /api/products`, `GET/PUT/DELETE /api/products/:id` |
| **Suppliers** | `GET /api/suppliers`, `GET /api/suppliers/full`, `POST /api/suppliers`, `PUT/DELETE /api/suppliers/:id` |
| **Bales & Thans** | `GET/POST /api/bales`, `GET /api/bales/:id`, `GET/POST /api/bales/:id/thans`, `GET /api/thans`, `POST /api/thans/:id/image` |
| **Operations & Search** | `GET /api/operations/dashboard`, `GET /api/inventory/search`, `POST /api/admin/recalculate-speeds` |
| **Sales & Retailers** | `GET/POST /api/transactions`, `GET/POST /api/retailers`, `PUT /api/retailers/:id` |
| **Quotations** | `GET/POST /api/quotations`, `GET /api/quotations/:id`, `PATCH /api/quotations/:id/status` |
| **Dealer Cockpit** | `GET /api/dealers/cockpit/summary`, `receivables`, `pending-orders`, `ageing-stock`, `dispatches` |
| **Analytics & Settings** | `GET /api/analytics/*`, `GET/PUT /api/admin/settings` |
| **AI Agents** | `POST /api/agents/chat` (SSE), `POST /api/agents/user-chat` (SSE), `POST /api/agents/query`, `POST /api/agents/procurement`, `GET/PUT/POST /api/agents/memory/*` |
| **WhatsApp & Health** | `GET/POST /webhooks/whatsapp`, `GET /health`, `GET /ready` |

---

## 8. Installation, Setup & Verification

### 1. Install Dependencies
```bash
npm install
cd frontend && npm install && cd ..
```

### 2. Configure Environment
```bash
cp backend/.env.example backend/.env
# Fill in DB_HOST, DB_USER, DB_PASSWORD, DB_NAME, JWT_SECRET (>=32 chars), REDIS_URL,
# and either GEMINI_API_KEY (AGENT_PROVIDER=gemini) or OPENAI_API_KEY + OPENAI_BASE_URL (AGENT_PROVIDER=openai)
```

### 3. Run Database Migrations & Optional Seed
```bash
npm run migrate
npm run migrate:status
# Optional sample dataset (check passwords before production use):
mariadb -u <user> -p <db_name> < database/seed.sql
```
> **Seed Accounts (`database/seed.sql`):** `admin` (`ktimpex123`) and `dealer` (`dealer123`). Change default credentials immediately in any non-local environment.

### 4. Run Services
```bash
# Backend API (port 5000)
npm start        # or `npm run dev` for watch mode

# Optional standalone BullMQ worker (if RUN_WORKER_IN_PROCESS=false)
npm run worker

# Frontend (port 5173)
cd frontend && npm run dev
```

### 5. Run Automated Tests
```bash
npm test
```
Runs 18 test suites (83 tests) covering configuration validation, health/readiness endpoints, SQL migration parsing, cross-tenant API/IDOR/AI-tool/memory isolation, WhatsApp intent routing, session isolation, and procurement fork verdicts.
