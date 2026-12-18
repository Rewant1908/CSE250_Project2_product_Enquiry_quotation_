// 008_erp_batch4_returns_bundles_payables.js
// Admin ERP Batch 4:
//   - Sales Returns & Credit Notes (`credit_notes`)
//   - Partial Dispatch / Backorders (`orders.ordered_meters`, `orders.dispatched_meters`, `orders.status`, `dispatches.dispatched_meters`, `dispatches.roll_codes`)
//   - Cut-Piece Lot Bundling (`cut_piece_bundles`, `thans.bundle_id`)
//   - Supplier Payables Ledger (`supplier_payments`)

export async function up(conn, { log = console.log } = {}) {
    log('[migrate] 008_erp_batch4_returns_bundles_payables: applying schema...')

    await conn.query(`
        CREATE TABLE IF NOT EXISTS credit_notes (
            credit_note_id     INT(11)       NOT NULL AUTO_INCREMENT,
            organization_id    INT UNSIGNED  NOT NULL,
            credit_note_number VARCHAR(30)   NOT NULL,
            invoice_id         INT(11)       DEFAULT NULL,
            retailer_id        INT(11)       DEFAULT NULL,
            customer_id        INT(11)       DEFAULT NULL,
            than_id            INT(11)       DEFAULT NULL,
            return_qty         DECIMAL(10,2) NOT NULL DEFAULT 0.00,
            rate               DECIMAL(10,2) NOT NULL DEFAULT 0.00,
            subtotal_amount    DECIMAL(12,2) NOT NULL DEFAULT 0.00,
            tax_rate           DECIMAL(5,2)  NOT NULL DEFAULT 0.00,
            tax_amount         DECIMAL(12,2) NOT NULL DEFAULT 0.00,
            total_amount       DECIMAL(12,2) NOT NULL DEFAULT 0.00,
            reason             VARCHAR(500)  NOT NULL,
            restock            TINYINT(1)    NOT NULL DEFAULT 1,
            status             ENUM('issued','applied','cancelled') NOT NULL DEFAULT 'issued',
            credit_date        DATE          NOT NULL,
            created_at         TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (credit_note_id),
            UNIQUE KEY uq_org_cn_number (organization_id, credit_note_number),
            KEY idx_cn_org_inv (organization_id, invoice_id),
            KEY idx_cn_org_ret (organization_id, retailer_id),
            CONSTRAINT fk_cn_org FOREIGN KEY (organization_id) REFERENCES organizations (organization_id) ON DELETE RESTRICT
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
    `)

    await conn.query(`
        ALTER TABLE orders
            MODIFY COLUMN status ENUM('confirmed','processing','packed','partially_dispatched','dispatched','delivered','cancelled') NOT NULL DEFAULT 'confirmed',
            ADD COLUMN IF NOT EXISTS ordered_meters    DECIMAL(10,2) DEFAULT NULL,
            ADD COLUMN IF NOT EXISTS dispatched_meters DECIMAL(10,2) NOT NULL DEFAULT 0.00;
    `)

    await conn.query(`
        ALTER TABLE dispatches
            ADD COLUMN IF NOT EXISTS dispatched_meters DECIMAL(10,2) DEFAULT NULL,
            ADD COLUMN IF NOT EXISTS roll_codes        VARCHAR(500)  DEFAULT NULL;
    `)

    await conn.query(`
        CREATE TABLE IF NOT EXISTS cut_piece_bundles (
            bundle_id              INT(11)       NOT NULL AUTO_INCREMENT,
            organization_id        INT UNSIGNED  NOT NULL,
            bundle_code            VARCHAR(40)   NOT NULL,
            bundle_name            VARCHAR(150)  NOT NULL,
            fabric_category        VARCHAR(100)  DEFAULT NULL,
            total_meters           DECIMAL(10,2) NOT NULL DEFAULT 0.00,
            bundle_price_per_meter DECIMAL(10,2) NOT NULL DEFAULT 0.00,
            status                 ENUM('available','sold') NOT NULL DEFAULT 'available',
            notes                  VARCHAR(500)  DEFAULT NULL,
            created_at             TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (bundle_id),
            UNIQUE KEY uq_org_bundle_code (organization_id, bundle_code),
            CONSTRAINT fk_bundle_org FOREIGN KEY (organization_id) REFERENCES organizations (organization_id) ON DELETE RESTRICT
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
    `)

    await conn.query(`
        ALTER TABLE thans
            ADD COLUMN IF NOT EXISTS bundle_id INT(11) DEFAULT NULL;
    `)
    await conn.query(`
        ALTER TABLE thans
            ADD KEY IF NOT EXISTS idx_thans_bundle (organization_id, bundle_id);
    `)

    await conn.query(`
        CREATE TABLE IF NOT EXISTS supplier_payments (
            supplier_payment_id INT(11)       NOT NULL AUTO_INCREMENT,
            organization_id     INT UNSIGNED  NOT NULL,
            supplier_id         INT(11)       NOT NULL,
            bale_id             INT(11)       DEFAULT NULL,
            amount_paid         DECIMAL(12,2) NOT NULL,
            payment_date        DATE          NOT NULL,
            mode                ENUM('cash','bank','upi','cheque','mixed') NOT NULL DEFAULT 'bank',
            reference_number    VARCHAR(100)  DEFAULT NULL,
            notes               VARCHAR(500)  DEFAULT NULL,
            created_at          TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (supplier_payment_id),
            KEY idx_sp_org_sup (organization_id, supplier_id),
            CONSTRAINT fk_sp_org FOREIGN KEY (organization_id) REFERENCES organizations (organization_id) ON DELETE RESTRICT,
            CONSTRAINT fk_sp_sup FOREIGN KEY (supplier_id)     REFERENCES suppliers (supplier_id)     ON DELETE RESTRICT
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
    `)

    log('[migrate] 008_erp_batch4_returns_bundles_payables: completed!')
}
