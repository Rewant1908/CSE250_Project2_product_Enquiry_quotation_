import express from 'express';
import pool from '../db.js';
import { checkPermission } from '../middleware/checkPermission.js';
import { getOrgId } from '../tenantContext.js';

const router = express.Router();

function currentOrgId(req) {
    return req.orgId || getOrgId(1);
}

// ── GET /api/products ─────────────────────────────────────────────────────────
router.get('/', checkPermission('VIEW_PRODUCTS'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const rows = await conn.query(
            `SELECT product_id, product_name, category, base_price,
                    hsn_code, min_order_qty, bale_price, cut_price
             FROM products WHERE organization_id = ? ORDER BY product_name`,
            [orgId]
        );
        res.json(rows);
    } catch (err) { res.status(500).json({ error: err.message }); }
    finally { if (conn) conn.release(); }
});

// ── GET /api/products/:id ─────────────────────────────────────────────────────
router.get('/:id', checkPermission('VIEW_PRODUCTS'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const rows = await conn.query(
            `SELECT product_id, product_name, category, base_price,
                    hsn_code, min_order_qty, bale_price, cut_price
             FROM products WHERE product_id = ? AND organization_id = ?`,
            [req.params.id, orgId]
        );
        if (!rows || rows.length === 0) {
            return res.status(404).json({ error: 'Product not found or access denied' });
        }
        res.json(rows[0]);
    } catch (err) { res.status(500).json({ error: err.message }); }
    finally { if (conn) conn.release(); }
});

// ── POST /api/products ────────────────────────────────────────────────────────
router.post('/', checkPermission('MANAGE_PRODUCTS'), async (req, res) => {
    const { product_name, category, base_price, hsn_code, min_order_qty, bale_price, cut_price } = req.body;
    if (!product_name || !category || !base_price)
        return res.status(400).json({ error: 'All fields required' });
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const result = await conn.query(
            `INSERT INTO products
                (organization_id, product_name, category, base_price, hsn_code, min_order_qty, bale_price, cut_price)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                orgId,
                product_name.trim(),
                category.trim(),
                base_price,
                hsn_code?.trim() || null,
                min_order_qty !== undefined && min_order_qty !== '' ? Number(min_order_qty) : 1,
                bale_price !== undefined && bale_price !== '' && bale_price !== null ? Number(bale_price) : null,
                cut_price !== undefined && cut_price !== '' && cut_price !== null ? Number(cut_price) : null,
            ]
        );
        res.status(201).json({ success: true, product_id: Number(result.insertId) });
    } catch (err) { res.status(500).json({ error: err.message }); }
    finally { if (conn) conn.release(); }
});

// ── PUT /api/products/:id ─────────────────────────────────────────────────────
router.put('/:id', checkPermission('MANAGE_PRODUCTS'), async (req, res) => {
    const { product_name, category, base_price, hsn_code, min_order_qty, bale_price, cut_price } = req.body;
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const result = await conn.query(
            `UPDATE products
             SET product_name  = COALESCE(?, product_name),
                 category      = COALESCE(?, category),
                 base_price    = COALESCE(?, base_price),
                 hsn_code      = ?,
                 min_order_qty = COALESCE(?, min_order_qty),
                 bale_price    = ?,
                 cut_price     = ?
             WHERE product_id = ? AND organization_id = ?`,
            [
                product_name?.trim() || null,
                category?.trim() || null,
                base_price ?? null,
                hsn_code !== undefined ? (hsn_code?.trim() || null) : null,
                min_order_qty !== undefined && min_order_qty !== '' ? Number(min_order_qty) : null,
                bale_price !== undefined && bale_price !== '' && bale_price !== null ? Number(bale_price) : null,
                cut_price !== undefined && cut_price !== '' && cut_price !== null ? Number(cut_price) : null,
                req.params.id,
                orgId
            ]
        );
        if (result.affectedRows === 0) {
            return res.status(404).json({ error: 'Product not found or access denied' });
        }
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: err.message }); }
    finally { if (conn) conn.release(); }
});

// ── DELETE /api/products/:id ──────────────────────────────────────────────────
router.delete('/:id', checkPermission('MANAGE_PRODUCTS'), async (req, res) => {
    let conn;
    try {
        const orgId = currentOrgId(req);
        conn = await pool.getConnection();
        const result = await conn.query(
            'DELETE FROM products WHERE product_id = ? AND organization_id = ?',
            [req.params.id, orgId]
        );
        if (result.affectedRows === 0) {
            return res.status(404).json({ error: 'Product not found or access denied' });
        }
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: err.message }); }
    finally { if (conn) conn.release(); }
});

export default router;
