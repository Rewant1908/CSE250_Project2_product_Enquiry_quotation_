/**
 * /api/saas — Milestone 3 SaaS Workspace Management
 *
 *   GET    /api/saas/my-orgs                   → List orgs current user belongs to (authenticated)
 *   GET    /api/saas/organization              → Org settings, billing config, plan & AI usage
 *   PUT    /api/saas/organization              → Update org branding, currency, tax_rate, invoice_prefix
 *   GET    /api/saas/members                   → List org team members + pending invitations
 *   POST   /api/saas/invitations               → Invite new admin/staff/dealer (enforces plan max_users)
 *   PATCH  /api/saas/members/:memberId         → Change member role or active status
 *   DELETE /api/saas/invitations/:inviteId     → Revoke pending invitation
 *   GET    /api/saas/super/organizations       → Super-admin platform tenant directory
 *   PATCH  /api/saas/super/organizations/:id   → Super-admin upgrade plan / toggle suspend
 */

import { Router } from 'express';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import pool from '../db.js';
import config from '../config.js';
import logger from '../logger.js';
import { checkPermission } from '../middleware/checkPermission.js';
import { getOrgId } from '../tenantContext.js';
import { currentUsagePeriod, PLAN_LIMITS } from '../services/usageMeterService.js';
import { auditFromReq } from '../services/auditService.js';
import {
    PLAN_CATALOG,
    addDaysIso,
    initiateGatewayPayment,
    lookupKhaltiStatus,
    activateSubscriptionBilling,
} from '../services/saasBillingService.js';

const router = Router();
const VALID_INVITE_ROLES = ['admin', 'staff', 'dealer'];
const VALID_PLANS = ['starter', 'growth', 'enterprise'];

function currentOrgId(req) {
    return req.orgId || getOrgId(1);
}

function requireSuperAdmin(req, res, next) {
    const authHeader = req.headers['authorization'];
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Unauthorized' });
    }
    try {
        const decoded = jwt.verify(authHeader.slice(7), config.auth.jwtSecret, { algorithms: ['HS256'] });
        if (decoded.platform_role !== 'super_admin') {
            return res.status(403).json({ error: 'Forbidden: super_admin access required' });
        }
        req.user = decoded;
        next();
    } catch {
        return res.status(401).json({ error: 'Invalid or expired token' });
    }
}

// ── GET /api/saas/my-orgs — List organizations the caller belongs to ──────────
router.get('/my-orgs', async (req, res) => {
    const authHeader = req.headers['authorization'];
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Unauthorized' });
    }
    let decoded;
    try {
        decoded = jwt.verify(authHeader.slice(7), config.auth.jwtSecret, { algorithms: ['HS256'] });
    } catch {
        return res.status(401).json({ error: 'Invalid or expired token' });
    }

    let conn;
    try {
        conn = await pool.getConnection();
        const orgs = await conn.query(
            `SELECT o.organization_id, o.name, o.slug, o.plan, o.currency, o.logo_url,
                    om.role AS org_role
             FROM organization_members om
             JOIN organizations o ON o.organization_id = om.organization_id
             WHERE om.user_id = ? AND om.is_active = 1 AND o.is_active = 1
             ORDER BY o.name ASC`,
            [decoded.user_id]
        );
        res.json({ orgs });
    } catch (err) {
        logger.error({ err }, '[saas] GET /my-orgs');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── GET /api/saas/organization ────────────────────────────────────────────────
router.get('/organization', checkPermission('MANAGE_SYSTEM'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const [org] = await conn.query(
            `SELECT organization_id, name, slug, currency, tax_rate, invoice_prefix, logo_url,
                    phone, email, address, plan, max_users, max_ai_messages_mo,
                    ai_messages_used_mo, usage_period, is_active, created_at,
                    whatsapp_phone_number_id, whatsapp_verify_token,
                    (whatsapp_token_enc IS NOT NULL AND whatsapp_token_enc <> '') AS has_whatsapp_token
             FROM organizations WHERE organization_id = ?`,
            [orgId]
        );
        if (!org) return res.status(404).json({ error: 'Organization not found' });

        const [seats] = await conn.query(
            `SELECT COUNT(*) AS active_members FROM organization_members WHERE organization_id = ? AND is_active = 1`,
            [orgId]
        );
        const [prodCount] = await conn.query(
            `SELECT COUNT(*) AS total_products FROM products WHERE organization_id = ?`,
            [orgId]
        );

        const period = currentUsagePeriod();
        const aiUsed = org.usage_period === period ? Number(org.ai_messages_used_mo || 0) : 0;

        res.json({
            organization: {
                ...org,
                ai_messages_used_mo: aiUsed,
                usage_period: period,
            },
            usage: {
                active_members: Number(seats?.active_members || 0),
                max_users: Number(org.max_users || 10),
                total_products: Number(prodCount?.total_products || 0),
                ai_messages_used: aiUsed,
                max_ai_messages_mo: Number(org.max_ai_messages_mo || 500),
            },
        });
    } catch (err) {
        logger.error({ err }, '[saas] GET /organization');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── PUT /api/saas/organization ────────────────────────────────────────────────
router.put('/organization', checkPermission('MANAGE_SYSTEM'), async (req, res) => {
    const {
        name, currency, tax_rate, invoice_prefix, logo_url, phone, email, address,
        whatsapp_phone_number_id, whatsapp_verify_token, whatsapp_token,
    } = req.body;
    if (!name?.trim()) return res.status(400).json({ error: 'Organization name is required' });
    const parsedTax = Number(tax_rate);
    if (tax_rate !== undefined && (Number.isNaN(parsedTax) || parsedTax < 0 || parsedTax > 50)) {
        return res.status(400).json({ error: 'tax_rate must be between 0 and 50' });
    }

    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const safePrefix = invoice_prefix
            ? String(invoice_prefix).replace(/[^A-Z0-9-]/gi, '').toUpperCase().slice(0, 12)
            : null;
        await conn.query(
            `UPDATE organizations
             SET name                     = ?,
                 currency                 = COALESCE(?, currency),
                 tax_rate                 = COALESCE(?, tax_rate),
                 invoice_prefix           = COALESCE(?, invoice_prefix),
                 logo_url                 = ?,
                 phone                    = ?,
                 email                    = ?,
                 address                  = ?,
                 whatsapp_phone_number_id = COALESCE(?, whatsapp_phone_number_id),
                 whatsapp_verify_token    = COALESCE(?, whatsapp_verify_token),
                 whatsapp_token_enc       = COALESCE(?, whatsapp_token_enc)
             WHERE organization_id = ?`,
            [
                name.trim(),
                currency ? String(currency).toUpperCase().slice(0, 10) : null,
                tax_rate !== undefined ? parsedTax : null,
                safePrefix || null,
                logo_url?.trim() || null,
                phone?.trim() || null,
                email?.trim() || null,
                address?.trim() || null,
                whatsapp_phone_number_id?.trim() || null,
                whatsapp_verify_token?.trim() || null,
                whatsapp_token?.trim() || null,
                orgId,
            ]
        );
        const [updated] = await conn.query(
            `SELECT organization_id, name, slug, currency, tax_rate, invoice_prefix, logo_url, phone, email, address, plan,
                    whatsapp_phone_number_id, whatsapp_verify_token,
                    (whatsapp_token_enc IS NOT NULL AND whatsapp_token_enc <> '') AS has_whatsapp_token
             FROM organizations WHERE organization_id = ?`,
            [orgId]
        );
        auditFromReq(req, {
            action: 'org.settings.update',
            resourceType: 'organization',
            resourceId: orgId,
            details: { name: updated.name, currency: updated.currency, tax_rate: updated.tax_rate, invoice_prefix: updated.invoice_prefix },
        });
        res.json({ success: true, organization: updated });
    } catch (err) {
        logger.error({ err }, '[saas] PUT /organization');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── GET /api/saas/members ─────────────────────────────────────────────────────
router.get('/members', checkPermission('MANAGE_SYSTEM'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const members = await conn.query(
            `SELECT om.member_id, om.user_id, om.role, om.is_active, om.created_at,
                    u.username, u.email
             FROM organization_members om
             JOIN users u ON u.user_id = om.user_id
             WHERE om.organization_id = ?
             ORDER BY FIELD(om.role, 'owner', 'admin', 'staff', 'dealer'), u.username ASC`,
            [orgId]
        );
        const invitations = await conn.query(
            `SELECT invite_id, email, role, token, status, expires_at, created_at
             FROM organization_invitations
             WHERE organization_id = ? AND status = 'pending'
             ORDER BY created_at DESC`,
            [orgId]
        );
        res.json({ members, invitations });
    } catch (err) {
        logger.error({ err }, '[saas] GET /members');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── POST /api/saas/invitations ────────────────────────────────────────────────
router.post('/invitations', checkPermission('MANAGE_SYSTEM'), async (req, res) => {
    const { email, role = 'dealer' } = req.body;
    if (!email?.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
        return res.status(400).json({ error: 'Valid email is required' });
    }
    if (!VALID_INVITE_ROLES.includes(role)) {
        return res.status(400).json({ error: `role must be one of: ${VALID_INVITE_ROLES.join(', ')}` });
    }

    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const [org] = await conn.query(
            `SELECT max_users FROM organizations WHERE organization_id = ?`,
            [orgId]
        );
        const [cnt] = await conn.query(
            `SELECT COUNT(*) AS seat_count FROM organization_members WHERE organization_id = ? AND is_active = 1`,
            [orgId]
        );
        const [pendingCnt] = await conn.query(
            `SELECT COUNT(*) AS p_count FROM organization_invitations WHERE organization_id = ? AND status = 'pending'`,
            [orgId]
        );
        const totalSeats = Number(cnt?.seat_count || 0) + Number(pendingCnt?.p_count || 0);
        const maxUsers = Number(org?.max_users || 10);
        if (totalSeats >= maxUsers) {
            return res.status(409).json({
                error: `User seat limit reached (${totalSeats}/${maxUsers}). Upgrade plan to invite more team members.`,
                code: 'SEAT_LIMIT_REACHED',
            });
        }

        const token = crypto.randomBytes(24).toString('hex');
        const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
        const ins = await conn.query(
            `INSERT INTO organization_invitations (organization_id, email, role, token, invited_by, status, expires_at)
             VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
            [orgId, email.trim().toLowerCase(), role, token, req.user.user_id, expiresAt]
        );
        const inviteUrl = `${config.frontendUrl}/?invite=${token}`;
        auditFromReq(req, {
            action: 'team.invite.create',
            resourceType: 'invitation',
            resourceId: ins.insertId,
            details: { email: email.trim().toLowerCase(), role },
        });
        res.status(201).json({
            success: true,
            invitation: {
                invite_id: Number(ins.insertId),
                email: email.trim().toLowerCase(),
                role,
                token,
                invite_url: inviteUrl,
                expires_at: expiresAt,
            },
        });
    } catch (err) {
        logger.error({ err }, '[saas] POST /invitations');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── PATCH /api/saas/members/:memberId ─────────────────────────────────────────
router.patch('/members/:memberId', checkPermission('MANAGE_SYSTEM'), async (req, res) => {
    const memberId = Number(req.params.memberId);
    const { role, is_active } = req.body;
    if (role !== undefined && !['owner', 'admin', 'staff', 'dealer'].includes(role)) {
        return res.status(400).json({ error: 'Invalid role' });
    }

    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const [member] = await conn.query(
            `SELECT member_id, user_id, role FROM organization_members WHERE member_id = ? AND organization_id = ?`,
            [memberId, orgId]
        );
        if (!member) return res.status(404).json({ error: 'Member not found' });

        await conn.query(
            `UPDATE organization_members
             SET role = COALESCE(?, role),
                 is_active = COALESCE(?, is_active)
             WHERE member_id = ? AND organization_id = ?`,
            [role || null, is_active !== undefined ? (is_active ? 1 : 0) : null, memberId, orgId]
        );
        auditFromReq(req, {
            action: 'team.member.update',
            resourceType: 'member',
            resourceId: memberId,
            details: { role: role ?? member.role, is_active },
        });
        res.json({ success: true });
    } catch (err) {
        logger.error({ err }, '[saas] PATCH /members/:memberId');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── DELETE /api/saas/invitations/:inviteId ────────────────────────────────────
router.delete('/invitations/:inviteId', checkPermission('MANAGE_SYSTEM'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const r = await conn.query(
            `UPDATE organization_invitations SET status = 'revoked'
             WHERE invite_id = ? AND organization_id = ? AND status = 'pending'`,
            [Number(req.params.inviteId), orgId]
        );
        if (Number(r.affectedRows) === 0) return res.status(404).json({ error: 'Invitation not found' });
        auditFromReq(req, {
            action: 'team.invite.revoke',
            resourceType: 'invitation',
            resourceId: req.params.inviteId,
        });
        res.json({ success: true });
    } catch (err) {
        logger.error({ err }, '[saas] DELETE /invitations/:inviteId');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── GET /api/saas/audit-logs — Per-Tenant Audit Trail ─────────────────────────
router.get('/audit-logs', checkPermission('MANAGE_SYSTEM'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        const { resource_type, action } = req.query;
        const limit = Math.max(1, Math.min(250, Number(req.query.limit || 100)));
        const clauses = ['organization_id = ?'];
        const params = [orgId];
        if (resource_type) { clauses.push('resource_type = ?'); params.push(String(resource_type)); }
        if (action)        { clauses.push('action LIKE ?');     params.push(`%${String(action)}%`); }
        params.push(limit);

        conn = await pool.getConnection();
        const logs = await conn.query(
            `SELECT audit_id, organization_id, user_id, username, action, resource_type,
                    resource_id, details_json, ip_address, created_at
             FROM audit_logs
             WHERE ${clauses.join(' AND ')}
             ORDER BY audit_id DESC
             LIMIT ?`,
            params
        );
        res.json({ logs });
    } catch (err) {
        logger.error({ err }, '[saas] GET /audit-logs');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── GET /api/saas/export — Tenant-Scoped Full Data Backup JSON ────────────────
router.get('/export', checkPermission('MANAGE_SYSTEM'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const [organization] = await conn.query(
            `SELECT organization_id, name, slug, currency, tax_rate, invoice_prefix,
                    phone, email, address, plan, created_at
             FROM organizations WHERE organization_id = ?`,
            [orgId]
        );
        if (!organization) return res.status(404).json({ error: 'Organization not found' });

        const exportTables = [
            'products',
            'suppliers',
            'purchase_orders',
            'bales',
            'thans',
            'customers',
            'retailers',
            'quotations',
            'quotation_items',
            'orders',
            'dispatches',
            'invoices',
            'payments',
            'credit_notes',
            'cut_piece_bundles',
            'supplier_payments',
            'transactions',
            'inventory_movements',
            'audit_logs',
        ];
        const data = {};
        for (const table of exportTables) {
            data[table] = await conn.query(`SELECT * FROM ${table} WHERE organization_id = ?`, [orgId]);
        }

        auditFromReq(req, {
            action: 'org.data.export',
            resourceType: 'organization',
            resourceId: orgId,
            details: { tables: exportTables.length },
        });

        res.setHeader('Content-Disposition', `attachment; filename="erp-export-${organization.slug || orgId}.json"`);
        res.json({
            exported_at: new Date().toISOString(),
            organization,
            data,
        });
    } catch (err) {
        logger.error({ err }, '[saas] GET /export');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── GET /api/saas/billing — Subscription Plans & Invoice History ──────────────
router.get('/billing', checkPermission('MANAGE_SYSTEM'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const [org] = await conn.query(
            `SELECT plan, plan_expires_at, max_users, max_ai_messages_mo FROM organizations WHERE organization_id = ?`,
            [orgId]
        );
        const history = await conn.query(
            `SELECT * FROM saas_billing_invoices
             WHERE organization_id = ?
             ORDER BY created_at DESC, billing_id DESC
             LIMIT 50`,
            [orgId]
        );
        res.json({
            current_plan: org?.plan || 'starter',
            plan_expires_at: org?.plan_expires_at || null,
            plans: Object.values(PLAN_CATALOG),
            history,
        });
    } catch (err) {
        logger.error({ err }, '[saas] GET /billing');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── POST /api/saas/billing/checkout — Initiate Plan Upgrade ───────────────────
router.post('/billing/checkout', checkPermission('MANAGE_SYSTEM'), async (req, res) => {
    const {
        plan,
        billing_cycle = 'monthly',
        payment_gateway = 'khalti',
        reference_no,
        notes,
    } = req.body;

    if (!['starter', 'growth', 'enterprise'].includes(plan)) {
        return res.status(400).json({ error: 'plan must be starter, growth, or enterprise' });
    }
    if (!['monthly', 'annual'].includes(billing_cycle)) {
        return res.status(400).json({ error: 'billing_cycle must be monthly or annual' });
    }
    if (!['khalti', 'esewa', 'bank_transfer', 'manual'].includes(payment_gateway)) {
        return res.status(400).json({ error: 'Unsupported payment_gateway' });
    }

    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        await conn.beginTransaction();

        const [org] = await conn.query(
            `SELECT organization_id, name, plan FROM organizations WHERE organization_id = ? FOR UPDATE`,
            [orgId]
        );
        if (!org) { await conn.rollback(); return res.status(404).json({ error: 'Organization not found' }); }

        const spec = PLAN_CATALOG[plan];
        const amount = billing_cycle === 'annual' ? spec.annual_npr : spec.monthly_npr;
        const startIso = new Date().toISOString().slice(0, 10);
        const endIso = addDaysIso(startIso, billing_cycle === 'annual' ? 365 : 30);

        const tempNo = `SUB-TMP-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
        const ins = await conn.query(
            `INSERT INTO saas_billing_invoices
                (organization_id, billing_number, plan, billing_cycle, amount, currency, payment_gateway,
                 gateway_txn_id, status, period_start, period_end, notes)
             VALUES (?, ?, ?, ?, ?, 'NPR', ?, ?, 'pending', ?, ?, ?)`,
            [
                orgId,
                tempNo,
                plan,
                billing_cycle,
                amount,
                payment_gateway,
                reference_no?.trim() || null,
                startIso,
                endIso,
                notes?.trim() || null,
            ]
        );
        const billingId = Number(ins.insertId);
        const billingNumber = `SUB-${startIso.slice(0, 4)}-${String(billingId).padStart(6, '0')}`;
        await conn.query(
            `UPDATE saas_billing_invoices SET billing_number = ? WHERE billing_id = ? AND organization_id = ?`,
            [billingNumber, billingId, orgId]
        );

        // Starter free tier activates immediately
        if (amount <= 0) {
            const [bRow] = await conn.query(
                `SELECT * FROM saas_billing_invoices WHERE billing_id = ? AND organization_id = ?`,
                [billingId, orgId]
            );
            await activateSubscriptionBilling(conn, orgId, bRow, 'FREE-TIER');
            await conn.commit();
            auditFromReq(req, {
                action: 'org.billing.downgrade',
                resourceType: 'billing',
                resourceId: billingId,
                details: { plan, billing_cycle },
            });
            return res.status(201).json({
                success: true,
                activated: true,
                billing: { ...bRow, status: 'paid' },
            });
        }

        const gw = await initiateGatewayPayment({
            billingNumber,
            amount,
            orgName: org.name,
            gateway: payment_gateway,
            returnUrl: `${config.frontendUrl}/`,
        });

        if (gw.pidx) {
            await conn.query(
                `UPDATE saas_billing_invoices SET gateway_pidx = ? WHERE billing_id = ? AND organization_id = ?`,
                [gw.pidx, billingId, orgId]
            );
        }

        await conn.commit();
        const [saved] = await conn.query(
            `SELECT * FROM saas_billing_invoices WHERE billing_id = ? AND organization_id = ?`,
            [billingId, orgId]
        );
        auditFromReq(req, {
            action: 'org.billing.checkout',
            resourceType: 'billing',
            resourceId: billingId,
            details: { plan, billing_cycle, amount, payment_gateway },
        });
        res.status(201).json({
            success: true,
            activated: false,
            billing: saved,
            gateway: gw,
        });
    } catch (err) {
        if (conn) await conn.rollback();
        logger.error({ err }, '[saas] POST /billing/checkout');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── POST /api/saas/billing/verify — Verify Gateway Payment & Upgrade Org ──────
router.post('/billing/verify', checkPermission('MANAGE_SYSTEM'), async (req, res) => {
    const { billing_id, pidx, transaction_id } = req.body;
    if (!billing_id && !pidx) {
        return res.status(400).json({ error: 'billing_id or pidx is required' });
    }

    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        await conn.beginTransaction();

        const [bRow] = billing_id
            ? await conn.query(
                `SELECT * FROM saas_billing_invoices WHERE billing_id = ? AND organization_id = ? FOR UPDATE`,
                [Number(billing_id), orgId]
              )
            : await conn.query(
                `SELECT * FROM saas_billing_invoices WHERE gateway_pidx = ? AND organization_id = ? FOR UPDATE`,
                [String(pidx), orgId]
              );
        if (!bRow) { await conn.rollback(); return res.status(404).json({ error: 'Billing invoice not found' }); }
        if (bRow.status === 'paid') {
            await conn.commit();
            return res.json({ success: true, already_paid: true, billing: bRow });
        }

        if (bRow.payment_gateway === 'bank_transfer' && !process.env.ALLOW_SELF_VERIFY_BANK) {
            await conn.rollback();
            return res.status(400).json({ error: 'Bank transfer invoices require Super-Admin approval' });
        }

        let txnId = transaction_id?.trim() || null;
        if (bRow.payment_gateway === 'khalti' && bRow.gateway_pidx) {
            const lookup = await lookupKhaltiStatus(bRow.gateway_pidx);
            if (lookup.status !== 'Completed') {
                await conn.rollback();
                return res.status(402).json({ error: `Payment status is ${lookup.status}` });
            }
            txnId = txnId || lookup.transaction_id || null;
        } else {
            txnId = txnId || `${bRow.payment_gateway.toUpperCase()}-VER-${Date.now()}`;
        }

        await activateSubscriptionBilling(conn, orgId, bRow, txnId);
        await conn.commit();

        const [updatedOrg] = await conn.query(
            `SELECT organization_id, plan, max_users, max_ai_messages_mo, plan_expires_at FROM organizations WHERE organization_id = ?`,
            [orgId]
        );
        const [updatedBill] = await conn.query(
            `SELECT * FROM saas_billing_invoices WHERE billing_id = ? AND organization_id = ?`,
            [bRow.billing_id, orgId]
        );
        auditFromReq(req, {
            action: 'org.billing.upgrade',
            resourceType: 'billing',
            resourceId: bRow.billing_id,
            details: { plan: bRow.plan, amount: bRow.amount, gateway: bRow.payment_gateway, txnId },
        });
        res.json({ success: true, organization: updatedOrg, billing: updatedBill });
    } catch (err) {
        if (conn) await conn.rollback();
        logger.error({ err }, '[saas] POST /billing/verify');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── POST /api/saas/super/billing/:billingId/approve — Super-Admin Bank Approval
router.post('/super/billing/:billingId/approve', requireSuperAdmin, async (req, res) => {
    const billingId = Number(req.params.billingId);
    const { transaction_id } = req.body;
    let conn;
    try {
        conn = await pool.getConnection();
        await conn.beginTransaction();
        const [bRow] = await conn.query(
            `SELECT * FROM saas_billing_invoices WHERE billing_id = ? FOR UPDATE`,
            [billingId]
        );
        if (!bRow) { await conn.rollback(); return res.status(404).json({ error: 'Billing invoice not found' }); }
        if (bRow.status === 'paid') {
            await conn.commit();
            return res.json({ success: true, already_paid: true, billing: bRow });
        }
        await activateSubscriptionBilling(conn, bRow.organization_id, bRow, transaction_id?.trim() || `SUPER-APP-${Date.now()}`);
        await conn.commit();
        const [updatedBill] = await conn.query(`SELECT * FROM saas_billing_invoices WHERE billing_id = ?`, [billingId]);
        res.json({ success: true, billing: updatedBill });
    } catch (err) {
        if (conn) await conn.rollback();
        logger.error({ err }, '[saas] POST /super/billing/:billingId/approve');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

// ── Super-Admin Console Routes ────────────────────────────────────────────────
router.get('/super/organizations', requireSuperAdmin, async (_req, res) => {
    let conn;
    try {
        conn = await pool.getConnection();
        const rows = await conn.query(
            `SELECT o.organization_id, o.name, o.slug, o.currency, o.tax_rate, o.invoice_prefix,
                    o.plan, o.max_users, o.max_ai_messages_mo, o.ai_messages_used_mo, o.usage_period,
                    o.is_active, o.created_at,
                    (SELECT COUNT(*) FROM organization_members om WHERE om.organization_id = o.organization_id AND om.is_active = 1) AS active_members,
                    (SELECT COUNT(*) FROM products p WHERE p.organization_id = o.organization_id) AS product_count,
                    (SELECT COUNT(*) FROM invoices i WHERE i.organization_id = o.organization_id) AS invoice_count
             FROM organizations o
             ORDER BY o.organization_id ASC`
        );
        res.json({ organizations: rows });
    } catch (err) {
        logger.error({ err }, '[saas] GET /super/organizations');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

router.patch('/super/organizations/:id', requireSuperAdmin, async (req, res) => {
    const targetOrgId = Number(req.params.id);
    const { plan, is_active, max_users, max_ai_messages_mo } = req.body;
    if (plan !== undefined && !VALID_PLANS.includes(plan)) {
        return res.status(400).json({ error: `plan must be one of: ${VALID_PLANS.join(', ')}` });
    }

    let conn;
    try {
        conn = await pool.getConnection();
        const [existing] = await conn.query(`SELECT organization_id FROM organizations WHERE organization_id = ?`, [targetOrgId]);
        if (!existing) return res.status(404).json({ error: 'Organization not found' });

        const defaults = plan ? PLAN_LIMITS[plan] : null;
        await conn.query(
            `UPDATE organizations
             SET plan               = COALESCE(?, plan),
                 is_active          = COALESCE(?, is_active),
                 max_users          = COALESCE(?, max_users),
                 max_ai_messages_mo = COALESCE(?, max_ai_messages_mo)
             WHERE organization_id = ?`,
            [
                plan || null,
                is_active !== undefined ? (is_active ? 1 : 0) : null,
                max_users !== undefined ? Number(max_users) : (defaults ? defaults.max_users : null),
                max_ai_messages_mo !== undefined ? Number(max_ai_messages_mo) : (defaults ? defaults.max_ai_messages_mo : null),
                targetOrgId,
            ]
        );
        const [updated] = await conn.query(`SELECT * FROM organizations WHERE organization_id = ?`, [targetOrgId]);
        res.json({ success: true, organization: updated });
    } catch (err) {
        logger.error({ err }, '[saas] PATCH /super/organizations/:id');
        res.status(500).json({ error: err.message });
    } finally { if (conn) conn.release(); }
});

export default router;
