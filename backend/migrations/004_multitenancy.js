// 004_multitenancy.js — Multi-Tenancy Core Migration (Milestone 2)
//
// 1. Creates `organizations` and `organization_members` tables.
// 2. Seeds initial organization: KT Impex (org_id = 1).
// 3. Adds `platform_role` and `organization_id` to `users`.
// 4. Backfills existing users into `organization_members` for org_id = 1.
// 5. Adds `organization_id` and composite tenant indexes to all business tables:
//    products, suppliers, bales, thans, customers, retailers, quotations,
//    quotation_items, transactions, inventory_movements, orders, dispatches,
//    invoices, payments, app_settings, retailer_embeddings, agent_memories.
// 6. Converts global UNIQUE constraints to composite (organization_id, code).
// 7. Updates `trg_quotation_accepted_stock_deduct` to propagate organization_id.

export async function up(conn, { log = console.log } = {}) {
    log('[migrate] 004_multitenancy: creating organizations and organization_members...')

    // ── 1. Create organizations table ──────────────────────────────────────────
    await conn.query(`
        CREATE TABLE IF NOT EXISTS organizations (
            organization_id INT UNSIGNED  NOT NULL AUTO_INCREMENT,
            name            VARCHAR(255)  NOT NULL,
            slug            VARCHAR(100)  NOT NULL,
            currency        VARCHAR(10)   NOT NULL DEFAULT 'NPR',
            tax_rate        DECIMAL(5,2)  NOT NULL DEFAULT 13.00,
            phone           VARCHAR(50)   DEFAULT NULL,
            email           VARCHAR(100)  DEFAULT NULL,
            address         TEXT          DEFAULT NULL,
            is_active       BOOLEAN       NOT NULL DEFAULT TRUE,
            created_at      TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at      TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            PRIMARY KEY (organization_id),
            UNIQUE KEY uq_org_slug (slug)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
    `)

    // ── 2. Seed initial organization: KT Impex ─────────────────────────────────
    await conn.query(`
        INSERT INTO organizations (organization_id, name, slug, currency, tax_rate, email)
        VALUES (1, 'KT Impex', 'kt-impex', 'NPR', 18.00, 'info@ktimpex.com')
        ON DUPLICATE KEY UPDATE name = VALUES(name), slug = VALUES(slug);
    `)

    // ── 3. Create organization_members table ───────────────────────────────────
    await conn.query(`
        CREATE TABLE IF NOT EXISTS organization_members (
            member_id       INT UNSIGNED NOT NULL AUTO_INCREMENT,
            organization_id INT UNSIGNED NOT NULL,
            user_id         INT(11)      NOT NULL,
            role            ENUM('owner','admin','staff','dealer') NOT NULL DEFAULT 'staff',
            is_active       BOOLEAN      NOT NULL DEFAULT TRUE,
            created_at      TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at      TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            PRIMARY KEY (member_id),
            UNIQUE KEY uq_org_member (organization_id, user_id),
            KEY idx_org_member_user (user_id),
            CONSTRAINT fk_org_member_org  FOREIGN KEY (organization_id) REFERENCES organizations (organization_id) ON DELETE CASCADE,
            CONSTRAINT fk_org_member_user FOREIGN KEY (user_id) REFERENCES users (user_id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
    `)

    // ── 4. Update users table ──────────────────────────────────────────────────
    log('[migrate] 004_multitenancy: updating users table...')
    await conn.query(`
        ALTER TABLE users
            ADD COLUMN IF NOT EXISTS platform_role   ENUM('super_admin','user') NOT NULL DEFAULT 'user',
            ADD COLUMN IF NOT EXISTS organization_id INT UNSIGNED DEFAULT NULL;
    `)
    await conn.query(`ALTER TABLE users ADD KEY IF NOT EXISTS idx_users_org (organization_id);`)
    await conn.query(`UPDATE users SET organization_id = 1 WHERE organization_id IS NULL;`)

    // Backfill organization_members from users
    await conn.query(`
        INSERT IGNORE INTO organization_members (organization_id, user_id, role)
        SELECT 1, user_id, IF(role = 'admin', 'admin', 'staff')
        FROM users;
    `)
    // Ensure primary admin is owner
    await conn.query(`
        UPDATE organization_members
        SET role = 'owner'
        WHERE organization_id = 1 AND user_id = (SELECT MIN(user_id) FROM users WHERE role = 'admin');
    `)

    // Helper to check if a foreign key exists
    async function hasForeignKey(table, constraintName) {
        const [row] = await conn.query(`
            SELECT COUNT(*) AS count
            FROM information_schema.TABLE_CONSTRAINTS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = ?
              AND CONSTRAINT_NAME = ?
              AND CONSTRAINT_TYPE = 'FOREIGN KEY'
        `, [table, constraintName])
        return Number(row?.count || 0) > 0
    }

    // ── 5. Add organization_id to business tables ──────────────────────────────
    const businessTables = [
        'products',
        'suppliers',
        'bales',
        'thans',
        'customers',
        'retailers',
        'quotations',
        'quotation_items',
        'transactions',
        'inventory_movements',
        'orders',
        'dispatches',
        'invoices',
        'payments',
        'retailer_embeddings',
        'agent_memories',
    ]

    for (const table of businessTables) {
        log(`[migrate] 004_multitenancy: scoping table '${table}'...`)
        // 1. Add column if not present
        await conn.query(`ALTER TABLE \`${table}\` ADD COLUMN IF NOT EXISTS organization_id INT UNSIGNED NOT NULL DEFAULT 1;`)
        // 2. Ensure backfill
        await conn.query(`UPDATE \`${table}\` SET organization_id = 1 WHERE organization_id = 0 OR organization_id IS NULL;`)
        // 3. Add index
        await conn.query(`ALTER TABLE \`${table}\` ADD KEY IF NOT EXISTS \`idx_${table}_org\` (organization_id);`)

        // 4. Add foreign key to organizations table if not present
        const fkName = `fk_${table}_org`
        if (!(await hasForeignKey(table, fkName))) {
            try {
                await conn.query(`
                    ALTER TABLE \`${table}\`
                    ADD CONSTRAINT \`${fkName}\`
                    FOREIGN KEY (organization_id) REFERENCES organizations (organization_id)
                    ON DELETE RESTRICT;
                `)
            } catch (err) {
                log(`[migrate] note: could not add foreign key ${fkName}: ${err.message}`)
            }
        }
    }

    // ── 6. Update Unique Constraints to Composite ──────────────────────────────
    log('[migrate] 004_multitenancy: converting global unique constraints to composite...')

    // suppliers: uq_supplier_name -> uq_org_supplier_name
    await conn.query(`ALTER TABLE suppliers DROP INDEX IF EXISTS uq_supplier_name;`)
    await conn.query(`ALTER TABLE suppliers ADD UNIQUE KEY IF NOT EXISTS uq_org_supplier_name (organization_id, supplier_name);`)

    // bales: uq_bale_code -> uq_org_bale_code
    await conn.query(`ALTER TABLE bales DROP INDEX IF EXISTS uq_bale_code;`)
    await conn.query(`ALTER TABLE bales ADD UNIQUE KEY IF NOT EXISTS uq_org_bale_code (organization_id, bale_code);`)

    // thans: uq_than_code -> uq_org_than_code
    await conn.query(`ALTER TABLE thans DROP INDEX IF EXISTS uq_than_code;`)
    await conn.query(`ALTER TABLE thans ADD UNIQUE KEY IF NOT EXISTS uq_org_than_code (organization_id, than_code);`)

    // quotations: quotation_number -> uq_org_quotation_number
    await conn.query(`ALTER TABLE quotations DROP INDEX IF EXISTS quotation_number;`)
    await conn.query(`ALTER TABLE quotations ADD UNIQUE KEY IF NOT EXISTS uq_org_quotation_number (organization_id, quotation_number);`)

    // invoices: uq_invoice_number -> uq_org_invoice_number
    await conn.query(`ALTER TABLE invoices DROP INDEX IF EXISTS uq_invoice_number;`)
    await conn.query(`ALTER TABLE invoices ADD UNIQUE KEY IF NOT EXISTS uq_org_invoice_number (organization_id, invoice_number);`)

    // agent_memories: uq_agent_memory -> uq_org_agent_memory
    await conn.query(`ALTER TABLE agent_memories DROP INDEX IF EXISTS uq_agent_memory;`)
    await conn.query(`ALTER TABLE agent_memories ADD UNIQUE KEY IF NOT EXISTS uq_org_agent_memory (organization_id, scope, username, agent_name);`)

    // app_settings: add organization_id and composite primary key
    await conn.query(`ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS organization_id INT UNSIGNED NOT NULL DEFAULT 1;`)
    await conn.query(`UPDATE app_settings SET organization_id = 1 WHERE organization_id = 0 OR organization_id IS NULL;`)
    // Check primary key of app_settings
    const [pkCheck] = await conn.query(`
        SELECT COUNT(*) as count FROM information_schema.KEY_COLUMN_USAGE
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'app_settings' AND CONSTRAINT_NAME = 'PRIMARY' AND COLUMN_NAME = 'organization_id'
    `)
    if (Number(pkCheck?.count || 0) === 0) {
        await conn.query(`ALTER TABLE app_settings DROP PRIMARY KEY;`)
        await conn.query(`ALTER TABLE app_settings ADD PRIMARY KEY (organization_id, setting_key);`)
    }

    // ── 7. Update Triggers to populate organization_id ──────────────────────────
    log('[migrate] 004_multitenancy: updating triggers for tenant awareness...')
    await conn.query(`DROP TRIGGER IF EXISTS trg_quotation_accepted_stock_deduct;`)
    await conn.query(`
        CREATE TRIGGER trg_quotation_accepted_stock_deduct
        AFTER UPDATE ON quotations
        FOR EACH ROW
        BEGIN
            IF NEW.status = 'accepted' AND OLD.status <> 'accepted' THEN
                BEGIN
                    DECLARE done         INT DEFAULT FALSE;
                    DECLARE v_qi_id      INT;
                    DECLARE v_than_id    INT;
                    DECLARE v_prod_id    INT;
                    DECLARE v_qty        DECIMAL(10,2);
                    DECLARE v_unit_price DECIMAL(10,2);
                    DECLARE v_cost       DECIMAL(10,2) DEFAULT 0.00;
                    DECLARE v_loc        VARCHAR(80);

                    DECLARE cur CURSOR FOR
                        SELECT item_id, than_id, product_id, quantity, unit_price_at_time
                        FROM quotation_items
                        WHERE quotation_id = NEW.quotation_id
                          AND than_id IS NOT NULL;

                    DECLARE CONTINUE HANDLER FOR NOT FOUND SET done = TRUE;

                    OPEN cur;
                    item_loop: LOOP
                        FETCH cur INTO v_qi_id, v_than_id, v_prod_id, v_qty, v_unit_price;
                        IF done THEN LEAVE item_loop; END IF;

                        SELECT cost_per_meter, warehouse_location
                        INTO v_cost, v_loc
                        FROM thans
                        WHERE than_id = v_than_id
                        LIMIT 1;

                        INSERT INTO transactions
                            (organization_id, retailer_id, quotation_id, than_id, product_id,
                             quantity, price, discount, payment_method,
                             cost_per_meter_at_sale, margin, transaction_date)
                        SELECT
                            NEW.organization_id,
                            r.retailer_id,
                            NEW.quotation_id,
                            v_than_id,
                            v_prod_id,
                            v_qty,
                            v_unit_price,
                            0.00,
                            'cash',
                            v_cost,
                            0.00,
                            CURDATE()
                        FROM customers c
                        LEFT JOIN retailers r ON r.customer_id = c.customer_id
                        WHERE c.customer_id = NEW.customer_id
                        LIMIT 1;

                        UPDATE thans
                        SET remaining_stock = GREATEST(remaining_stock - v_qty, 0),
                            updated_at      = CURRENT_TIMESTAMP()
                        WHERE than_id = v_than_id;

                        UPDATE thans
                        SET status     = 'sold_out',
                            updated_at = CURRENT_TIMESTAMP()
                        WHERE than_id = v_than_id
                          AND remaining_stock = 0;

                        INSERT INTO inventory_movements
                            (organization_id, than_id, movement_type, quantity, from_location, to_location,
                             reference_type, reference_id, notes, movement_date)
                        VALUES
                            (NEW.organization_id, v_than_id, 'stock_out', v_qty, v_loc, NULL,
                             'quotation', NEW.quotation_id,
                             CONCAT('Auto stock-out: quotation #', NEW.quotation_id, ' accepted'),
                             CURRENT_TIMESTAMP());
                    END LOOP;
                    CLOSE cur;
                END;
            END IF;
        END;
    `)

    log('[migrate] 004_multitenancy: completed successfully!')
}
