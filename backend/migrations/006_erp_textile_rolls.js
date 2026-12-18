// 006_erp_textile_rolls.js — Admin ERP Batch 2: Deep Textile Roll & Pricing Attributes
//
// Adds domain-specific textile columns that horizontal ERPs require paid plugins for:
//   - products: HSN code, minimum order quantity, bale rate, and cut-piece rate
//   - thans: shade/dye lot, width (inches), shrinkage %, finish type, and remnant flag

export async function up(conn, { log = console.log } = {}) {
    log('[migrate] 006_erp_textile_rolls: upgrading products and thans for deep textile attributes...')

    await conn.query(`
        ALTER TABLE products
            ADD COLUMN IF NOT EXISTS hsn_code      VARCHAR(20)   DEFAULT NULL,
            ADD COLUMN IF NOT EXISTS min_order_qty DECIMAL(10,2) NOT NULL DEFAULT 1.00,
            ADD COLUMN IF NOT EXISTS bale_price    DECIMAL(10,2) DEFAULT NULL,
            ADD COLUMN IF NOT EXISTS cut_price     DECIMAL(10,2) DEFAULT NULL;
    `)

    await conn.query(`
        ALTER TABLE thans
            ADD COLUMN IF NOT EXISTS shade_lot     VARCHAR(40)  DEFAULT NULL,
            ADD COLUMN IF NOT EXISTS width_inches  DECIMAL(5,1) DEFAULT NULL,
            ADD COLUMN IF NOT EXISTS shrinkage_pct DECIMAL(4,1) DEFAULT NULL,
            ADD COLUMN IF NOT EXISTS finish_type   VARCHAR(60)  DEFAULT NULL,
            ADD COLUMN IF NOT EXISTS is_remnant    TINYINT(1)   NOT NULL DEFAULT 0;
    `)

    await conn.query(`
        ALTER TABLE thans
            ADD KEY IF NOT EXISTS idx_thans_shade_lot (organization_id, shade_lot);
    `)

    // Flag any existing available roll under 3m as remnant
    await conn.query(`
        UPDATE thans SET is_remnant = 1
        WHERE remaining_stock > 0 AND remaining_stock < 3 AND is_remnant = 0;
    `)

    log('[migrate] 006_erp_textile_rolls: completed!')
}
