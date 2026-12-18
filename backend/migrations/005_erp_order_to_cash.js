// 005_erp_order_to_cash.js — Admin ERP Batch 1: Order, Dispatch, Invoice & Payment Reconciliation
//
// Upgrades existing tables (`retailers`, `orders`, `dispatches`, `invoices`) to support
// full textile wholesale order-to-cash fulfillment:
//   - Retailer credit limits, credit days, and GST/VAT registration
//   - Order numbers (KTO-YYYY-XXXXXX) and optional direct-sale linkage
//   - Textile transport / Bilty (LR) fields on dispatches
//   - Tax breakdown & direct-sale linkage on invoices
//   - Backfills confirmed orders for existing accepted quotations lacking an order row

export async function up(conn, { log = console.log } = {}) {
    log('[migrate] 005_erp_order_to_cash: upgrading retailers, orders, dispatches, invoices...')

    // 1. Retailers: credit limit, credit days, GST/VAT number
    await conn.query(`
        ALTER TABLE retailers
            ADD COLUMN IF NOT EXISTS credit_limit   DECIMAL(15,2) DEFAULT NULL,
            ADD COLUMN IF NOT EXISTS credit_days    INT NOT NULL DEFAULT 30,
            ADD COLUMN IF NOT EXISTS gst_vat_number VARCHAR(50) DEFAULT NULL;
    `)

    // 2. Orders: nullable quotation_id (allow direct sales), order_number, transaction_id
    await conn.query(`
        ALTER TABLE orders
            MODIFY COLUMN quotation_id INT(11) DEFAULT NULL,
            ADD COLUMN IF NOT EXISTS order_number   VARCHAR(30) DEFAULT NULL,
            ADD COLUMN IF NOT EXISTS transaction_id INT(11) DEFAULT NULL;
    `)
    await conn.query(`
        ALTER TABLE orders
            ADD UNIQUE KEY IF NOT EXISTS uq_org_order_number (organization_id, order_number);
    `)

    // 3. Dispatches: textile transport / LR (Bilty) fields
    await conn.query(`
        ALTER TABLE dispatches
            ADD COLUMN IF NOT EXISTS transporter_name VARCHAR(120) DEFAULT NULL,
            ADD COLUMN IF NOT EXISTS lr_number        VARCHAR(100) DEFAULT NULL,
            ADD COLUMN IF NOT EXISTS bale_count       INT DEFAULT NULL,
            ADD COLUMN IF NOT EXISTS freight_charges  DECIMAL(12,2) NOT NULL DEFAULT 0.00;
    `)

    // 4. Invoices: nullable order_id (allow direct-sale invoices), transaction_id, customer_id, tax fields
    await conn.query(`
        ALTER TABLE invoices
            MODIFY COLUMN order_id INT(11) DEFAULT NULL,
            ADD COLUMN IF NOT EXISTS transaction_id  INT(11) DEFAULT NULL,
            ADD COLUMN IF NOT EXISTS customer_id     INT(11) DEFAULT NULL,
            ADD COLUMN IF NOT EXISTS subtotal_amount DECIMAL(15,2) NOT NULL DEFAULT 0.00,
            ADD COLUMN IF NOT EXISTS tax_rate        DECIMAL(5,2)  NOT NULL DEFAULT 18.00,
            ADD COLUMN IF NOT EXISTS tax_amount      DECIMAL(15,2) NOT NULL DEFAULT 0.00,
            ADD COLUMN IF NOT EXISTS notes           VARCHAR(500) DEFAULT NULL;
    `)
    await conn.query(`
        ALTER TABLE invoices
            ADD KEY IF NOT EXISTS idx_invoice_txn (transaction_id),
            ADD KEY IF NOT EXISTS idx_invoice_customer (customer_id);
    `)

    // 5. Backfill orders for accepted quotations that do not have an orders row yet
    const missingOrders = await conn.query(`
        SELECT q.quotation_id, q.organization_id, q.customer_id, q.created_at,
               (SELECT r.retailer_id FROM retailers r
                WHERE r.customer_id = q.customer_id
                  AND r.organization_id = q.organization_id
                  AND (r.is_deleted = 0 OR r.is_deleted IS NULL)
                LIMIT 1) AS retailer_id
        FROM quotations q
        LEFT JOIN orders o
          ON o.quotation_id = q.quotation_id
         AND o.organization_id = q.organization_id
        WHERE q.status = 'accepted' AND o.order_id IS NULL
    `)

    for (const row of missingOrders) {
        const res = await conn.query(
            `INSERT INTO orders
                (organization_id, quotation_id, customer_id, retailer_id, status, notes)
             VALUES (?, ?, ?, ?, 'confirmed', 'Backfilled from accepted quotation')`,
            [row.organization_id, row.quotation_id, row.customer_id || null, row.retailer_id || null]
        )
        const orderId = Number(res.insertId)
        const year = row.created_at ? new Date(row.created_at).getFullYear() : new Date().getFullYear()
        const orderNumber = `KTO-${year}-${String(orderId).padStart(6, '0')}`
        await conn.query(
            `UPDATE orders SET order_number = ? WHERE order_id = ? AND organization_id = ?`,
            [orderNumber, orderId, row.organization_id]
        )
    }

    log(`[migrate] 005_erp_order_to_cash: completed (backfilled ${missingOrders.length} orders)`)
}
