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
| **Testing & CI** | Node built-in test runner (`node --test`), 26 suites / 117 tests, k6 load smoke script, GitHub Actions CI (`.github/workflows/ci.yml`) |

---

## 4. Role-Based Portals

### Admin / Owner Portal (`role: 'owner' | 'admin'`)
1. **Operations** (`OperationsDashboard`) — Inventory KPIs, stock cost vs. retail value, unrealized margin, category movement, retailer/supplier signals, live than search, rack-to-rack transfers, shrinkage/damage adjustments, remnant filtering, and Cut-Piece Lot Bundling.
2. **Dead Stock** (`DeadStockAnalytics`) — 60+ day idle capital analysis, configurable dead-stock threshold, one-click clearance liquidation markdowns.
3. **Analytics** (`AnalyticsDashboard`) — Monthly P&L, payment aging, GST/VAT Tax Register (sales/purchases/debit notes/HSN), Festival Demand Forecast, margin per supplier & retailer, best/worst performing bales.
4. **Record Sale** (`SaleRecorder`) — Direct sale against a than with live stock validation, credit-limit guard/override, instant Tax Invoice generation, and margin calculation.
5. **Retailers** (`RetailerManager`) — Retailer profiles, credit limits/days, GST/VAT registration, full party ledger, and Auto-FIFO lump-sum payment collection.
6. **Suppliers** (`SupplierManager`) — Supplier & factory intelligence, Mill Purchase Orders (POs) with short-supply tracking, and Supplier Payables Ledger + mill payments.
7. **Bale Intake** (`BaleManager`) — Register incoming factory bales linked to POs, break down into thans (`shade_lot`, `width_inches`, `shrinkage_pct`, `finish_type`, remnant auto-flag), and process Mill Bale Returns with Debit Notes.
8. **Quotation Requests** (`QuotationHistory`) — Review dealer quotations, accept/decline, manage partial/full dispatches (Transporter, Bilty/LR, Vehicle, Bales), Tax Invoices, and Sales Return Credit Notes.
9. **Manage Products** (`AdminProductManager`) — Master textile catalogue CRUD with `hsn_code`, `min_order_qty` (MOQ), `bale_price`, and `cut_price` tiers.
10. **AI Agents** (`AgentChat`) — SSE-streaming Coordinator Boss Agent & domain specialists executing full Textile ERP read/write actions.
11. **SaaS Workspace Modal** (`SaasWorkspaceModal`) — White-label org branding, currency & VAT/GST rate, custom invoice prefix, team invites & role management, monthly AI quota metering, WhatsApp tenant config, audit log viewer, full JSON data export, and Super-Admin console.

### Dealer Portal (`role: 'staff' | 'dealer' | 'user'`)
1. **Dashboard** (`DealerDashboard`) — Personal KPIs, Credit Exposure card, quick cockpit access, and dealer AI assistant.
2. **Register Dealer / Customer** (`CustomerForm`) — Customer onboarding with validation.
3. **Create Quotation** (`QuotationForm`) — Specific roll (`than_id`) selector, automatic tiered pricing (`Cut-Piece <10m`, `Than Rate`, `Bale 50m+`, `Clearance`), MOQ/stock & credit checks, and dynamic org tax preview.
4. **My Quotations** (`QuotationHistory`) — Dealer-scoped quotation, fulfillment, roll specs (`shade_lot`, `width_inches`), and read-only Tax Invoice preview.
5. **Receivables Ageing**, **Pending Orders**, **Ageing Stock**, **Dispatch Status** — Real-time dealer cockpit with unpaid invoice ageing, Tax Invoice preview, one-click `⚡ Quote Roll`, and Bilty/LR dispatch tracking.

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
- `005_erp_order_to_cash.js` — Order-to-Cash tables/columns (`orders`, `dispatches`, `invoices`, `payments`, retailer `credit_limit`, `credit_days`, `gst_vat_number`).
- `006_erp_textile_rolls.js` — Product tiers (`hsn_code`, `min_order_qty`, `bale_price`, `cut_price`) and roll specs (`shade_lot`, `width_inches`, `shrinkage_pct`, `finish_type`, `is_remnant`).
- `007_erp_procurement_analytics.js` — `purchase_orders`, bale short-supply & mill return debit notes, clearance markdown flags.
- `008_erp_batch4_returns_bundles_payables.js` — `credit_notes`, partial dispatch legs, `cut_piece_bundles`, and `supplier_payments`.
- `009_saas_layer.js` — Org plans, `invoice_prefix`, branding (`logo_url`), monthly AI quota metering, and `organization_invitations`.
- `010_scale_audit_whatsapp.js` — `audit_logs` table and per-tenant WhatsApp Cloud API credentials on `organizations`.

---

## 7. Key API Endpoints

| Domain | Endpoints |
|---|---|
| **Auth & SaaS Onboarding** | `POST /api/auth/register-org`, `POST /api/auth/accept-invite`, `POST /api/auth/switch-org`, `POST /api/auth/login`, `POST /api/auth/signup` |
| **SaaS Workspace** | `GET/PUT /api/saas/organization`, `GET/POST/PATCH/DELETE /api/saas/members` & `invitations`, `GET /api/saas/my-orgs`, `GET /api/saas/audit-logs`, `GET /api/saas/export`, `/api/saas/super/organizations` |
| **Products** | `GET/POST /api/products`, `GET/PUT/DELETE /api/products/:id` |
| **Suppliers & POs** | `GET/POST/PUT/DELETE /api/suppliers`, `GET/POST/PATCH /api/suppliers/purchase-orders`, `GET /api/suppliers/:id/ledger`, `POST /api/suppliers/:id/payments` |
| **Bales & Thans** | `GET/POST /api/bales`, `POST /api/bales/:id/thans`, `POST /api/bales/:id/return`, `POST /api/operations/thans/:id/transfer`, `adjust`, `clearance`, `GET/POST /api/operations/bundles` |
| **Orders, Dispatches & Invoices** | `GET /api/orders`, `PATCH /api/orders/:id/status`, `POST /api/orders/:id/dispatch`, `GET/POST /api/invoices`, `POST /api/invoices/:id/payments`, `GET/POST /api/invoices/credit-notes` |
| **Sales & Retailers** | `GET/POST /api/transactions`, `GET/POST/PUT /api/retailers`, `GET /api/retailers/:id/ledger`, `POST /api/retailers/:id/payments` |
| **Quotations** | `GET/POST /api/quotations`, `GET /api/quotations/:id`, `PATCH /api/quotations/:id/status` |
| **Dealer Cockpit** | `GET /api/dealers/cockpit/kpis`, `receivables`, `pending-orders`, `ageing-stock`, `dispatches`, `invoices/:invoiceId` |
| **Analytics & Settings** | `GET /api/analytics/*` (`tax-register`, `festival-forecast`, margins), `GET/PUT /api/admin/settings` |
| **AI Agents & WhatsApp** | `POST /api/agents/chat` (SSE), `POST /api/agents/user-chat` (SSE), `GET/POST /api/whatsapp/webhook`, `GET /health`, `GET /ready` |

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

### 5. Run Automated Tests, Backups & Load Smoke Tests
```bash
npm test                                  # Runs 26 suites (117 tests)
npm run backup                            # Compressed MariaDB backup to backups/
k6 run tests/load/k6-erp-smoke.js         # Load test smoke verification
```
