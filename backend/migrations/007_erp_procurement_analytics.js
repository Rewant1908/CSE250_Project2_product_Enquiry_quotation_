// 007_erp_procurement_analytics.js — Admin ERP Batch 3: Supplier POs, Short-Supply, Mill Returns & Clearance
//
// Adds:
//   - `purchase_orders` table (tenant-scoped mill POs prior to bale intake)
//   - `bales` columns: po_id, expected_meters, short_meters, return_reason, debit_note_amount
//   - `thans` columns: original_selling_price, is_clearance (for dead-stock markdown tracking)

export async function up(conn, { log = console.log } = {}) {
    log('[migrate] 007_erp_procurement_analytics: creating purchase_orders and upgrading bales/thans...')

    await conn.query(`
        CREATE TABLE IF NOT EXISTS purchase_orders (
            po_id            INT(11)       NOT NULL AUTO_INCREMENT,
            organization_id  INT UNSIGNED  NOT NULL,
            po_number        VARCHAR(30)   NOT NULL,
            supplier_id      INT(11)       NOT NULL,
            fabric_category  VARCHAR(100)  NOT NULL,
            expected_rolls   INT(11)       NOT NULL DEFAULT 1,
            expected_meters  DECIMAL(10,2) NOT NULL DEFAULT 0.00,
            expected_cost    DECIMAL(12,2) NOT NULL DEFAULT 0.00,
            expected_arrival DATE          DEFAULT NULL,
            status           ENUM('ordered','partial','received','cancelled') NOT NULL DEFAULT 'ordered',
            notes            VARCHAR(500)  DEFAULT NULL,
            created_at       TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at       TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            PRIMARY KEY (po_id),
            UNIQUE KEY uq_org_po_number (organization_id, po_number),
            KEY idx_po_org_supplier (organization_id, supplier_id),
            CONSTRAINT fk_po_org      FOREIGN KEY (organization_id) REFERENCES organizations (organization_id) ON DELETE RESTRICT,
            CONSTRAINT fk_po_supplier FOREIGN KEY (supplier_id)     REFERENCES suppliers (supplier_id)     ON DELETE RESTRICT
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
    `)

    await conn.query(`
        ALTER TABLE bales
            ADD COLUMN IF NOT EXISTS po_id             INT(11)       DEFAULT NULL,
            ADD COLUMN IF NOT EXISTS expected_meters   DECIMAL(10,2) DEFAULT NULL,
            ADD COLUMN IF NOT EXISTS short_meters      DECIMAL(10,2) DEFAULT NULL,
            ADD COLUMN IF NOT EXISTS return_reason     VARCHAR(500)  DEFAULT NULL,
            ADD COLUMN IF NOT EXISTS debit_note_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00;
    `)
    await conn.query(`
        ALTER TABLE bales
            ADD KEY IF NOT EXISTS idx_bales_po (organization_id, po_id);
    `)

    await conn.query(`
        ALTER TABLE thans
            ADD COLUMN IF NOT EXISTS original_selling_price DECIMAL(10,2) DEFAULT NULL,
            ADD COLUMN IF NOT EXISTS is_clearance           TINYINT(1)    NOT NULL DEFAULT 0;
    `)

    log('[migrate] 007_erp_procurement_analytics: completed!')
}
