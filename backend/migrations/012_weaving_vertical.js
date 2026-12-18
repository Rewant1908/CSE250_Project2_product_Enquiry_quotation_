// 012_weaving_vertical.js — First Manufacturing Vertical: Grey-Fabric Weaving ERP
//
// Creates tenant-scoped tables for:
//   - Yarn specifications & yarn lots + transactional yarn stock ledger
//   - Fabric constructions (with version/effective date)
//   - Looms & defect codes
//   - Weaving production orders & warp beams
//   - Shift production entries & immutable corrective entries
//   - Grey-fabric roll receipts, quality inspection history & cost entries
// Extends `thans` with optional `stock_source` and `weaving_roll_id` traceability
// without disrupting existing trader bale->than workflows.

export async function up(conn, { log = console.log } = {}) {
    log('[migrate] 012_weaving_vertical: creating grey-fabric weaving schema...')

    await conn.query(`
        CREATE TABLE IF NOT EXISTS yarn_specs (
            yarn_spec_id          INT(11)       NOT NULL AUTO_INCREMENT,
            organization_id       INT UNSIGNED  NOT NULL,
            spec_code             VARCHAR(40)   NOT NULL,
            yarn_name             VARCHAR(140)  NOT NULL,
            yarn_count            VARCHAR(40)   NOT NULL,
            unit                  ENUM('kg','cone','bag','lb') NOT NULL DEFAULT 'kg',
            composition           VARCHAR(120)  NOT NULL DEFAULT '100% Cotton',
            ply                   TINYINT UNSIGNED NOT NULL DEFAULT 1,
            twist                 VARCHAR(40)   DEFAULT NULL,
            standard_cost_per_unit DECIMAL(12,2) DEFAULT NULL,
            is_active             TINYINT(1)    NOT NULL DEFAULT 1,
            notes                 VARCHAR(500)  DEFAULT NULL,
            created_at            TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at            TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            PRIMARY KEY (yarn_spec_id),
            UNIQUE KEY uq_org_yarn_spec_code (organization_id, spec_code),
            KEY idx_ys_org_active (organization_id, is_active),
            CONSTRAINT fk_ys_org FOREIGN KEY (organization_id) REFERENCES organizations (organization_id) ON DELETE RESTRICT
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
    `)

    await conn.query(`
        CREATE TABLE IF NOT EXISTS yarn_lots (
            yarn_lot_id        INT(11)       NOT NULL AUTO_INCREMENT,
            organization_id    INT UNSIGNED  NOT NULL,
            yarn_spec_id       INT(11)       NOT NULL,
            supplier_id        INT(11)       DEFAULT NULL,
            po_id              INT(11)       DEFAULT NULL,
            lot_code           VARCHAR(60)   NOT NULL,
            receipt_date       DATE          NOT NULL,
            received_qty       DECIMAL(12,3) NOT NULL,
            available_qty      DECIMAL(12,3) NOT NULL,
            unit               ENUM('kg','cone','bag','lb') NOT NULL DEFAULT 'kg',
            unit_cost          DECIMAL(12,2) DEFAULT NULL,
            warehouse_location VARCHAR(80)   DEFAULT NULL,
            quality_status     ENUM('approved','quarantine','rejected') NOT NULL DEFAULT 'approved',
            notes              VARCHAR(500)  DEFAULT NULL,
            created_at         TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at         TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            PRIMARY KEY (yarn_lot_id),
            UNIQUE KEY uq_org_yarn_lot_code (organization_id, lot_code),
            KEY idx_yl_org_spec_status (organization_id, yarn_spec_id, quality_status),
            KEY idx_yl_org_avail (organization_id, available_qty),
            CONSTRAINT fk_yl_org      FOREIGN KEY (organization_id) REFERENCES organizations (organization_id) ON DELETE RESTRICT,
            CONSTRAINT fk_yl_spec     FOREIGN KEY (yarn_spec_id)    REFERENCES yarn_specs (yarn_spec_id)     ON DELETE RESTRICT,
            CONSTRAINT fk_yl_supplier FOREIGN KEY (supplier_id)     REFERENCES suppliers (supplier_id)      ON DELETE SET NULL,
            CONSTRAINT fk_yl_po       FOREIGN KEY (po_id)           REFERENCES purchase_orders (po_id)      ON DELETE SET NULL,
            CONSTRAINT chk_yl_qty     CHECK (received_qty > 0 AND available_qty >= 0)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
    `)

    await conn.query(`
        CREATE TABLE IF NOT EXISTS fabric_constructions (
            construction_id         INT(11)       NOT NULL AUTO_INCREMENT,
            organization_id         INT UNSIGNED  NOT NULL,
            construction_code       VARCHAR(50)   NOT NULL,
            construction_name       VARCHAR(160)  NOT NULL,
            version                 INT(11)       NOT NULL DEFAULT 1,
            effective_date          DATE          NOT NULL,
            warp_yarn_spec_id       INT(11)       NOT NULL,
            weft_yarn_spec_id       INT(11)       NOT NULL,
            epi                     DECIMAL(6,2)  DEFAULT NULL COMMENT 'Ends per inch',
            ppi                     DECIMAL(6,2)  DEFAULT NULL COMMENT 'Picks per inch',
            target_width_inches     DECIMAL(5,1)  NOT NULL,
            target_gsm              DECIMAL(6,1)  DEFAULT NULL,
            warp_qty_per_output     DECIMAL(10,4) NOT NULL DEFAULT 0.1200 COMMENT 'Planned warp yarn units per 1 output unit',
            weft_qty_per_output     DECIMAL(10,4) NOT NULL DEFAULT 0.1100 COMMENT 'Planned weft yarn units per 1 output unit',
            shrinkage_allowance_pct DECIMAL(4,1)  NOT NULL DEFAULT 2.0,
            output_unit             ENUM('meter','yard') NOT NULL DEFAULT 'meter',
            product_id              INT(11)       DEFAULT NULL,
            is_active               TINYINT(1)    NOT NULL DEFAULT 1,
            notes                   VARCHAR(500)  DEFAULT NULL,
            created_at              TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at              TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            PRIMARY KEY (construction_id),
            UNIQUE KEY uq_org_const_ver (organization_id, construction_code, version),
            KEY idx_fc_org_active (organization_id, is_active),
            CONSTRAINT fk_fc_org   FOREIGN KEY (organization_id)   REFERENCES organizations (organization_id) ON DELETE RESTRICT,
            CONSTRAINT fk_fc_warp  FOREIGN KEY (warp_yarn_spec_id) REFERENCES yarn_specs (yarn_spec_id)     ON DELETE RESTRICT,
            CONSTRAINT fk_fc_weft  FOREIGN KEY (weft_yarn_spec_id) REFERENCES yarn_specs (yarn_spec_id)     ON DELETE RESTRICT,
            CONSTRAINT fk_fc_prod  FOREIGN KEY (product_id)        REFERENCES products (product_id)        ON DELETE SET NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
    `)

    await conn.query(`
        CREATE TABLE IF NOT EXISTS weaving_looms (
            loom_id            INT(11)       NOT NULL AUTO_INCREMENT,
            organization_id    INT UNSIGNED  NOT NULL,
            loom_code          VARCHAR(40)   NOT NULL,
            loom_name          VARCHAR(120)  NOT NULL,
            loom_type          ENUM('rapier','airjet','waterjet','projectile','shuttle','powerloom') NOT NULL DEFAULT 'rapier',
            reed_space_inches  DECIMAL(5,1)  DEFAULT NULL,
            rpm                INT(11)       DEFAULT NULL,
            daily_capacity_m   DECIMAL(8,2)  DEFAULT NULL,
            location           VARCHAR(80)   DEFAULT NULL,
            status             ENUM('active','maintenance','inactive') NOT NULL DEFAULT 'active',
            notes              VARCHAR(500)  DEFAULT NULL,
            created_at         TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at         TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            PRIMARY KEY (loom_id),
            UNIQUE KEY uq_org_loom_code (organization_id, loom_code),
            KEY idx_wl_org_status (organization_id, status),
            CONSTRAINT fk_wl_org FOREIGN KEY (organization_id) REFERENCES organizations (organization_id) ON DELETE RESTRICT
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
    `)

    await conn.query(`
        CREATE TABLE IF NOT EXISTS weaving_defect_codes (
            defect_id       INT(11)       NOT NULL AUTO_INCREMENT,
            organization_id INT UNSIGNED  NOT NULL,
            defect_code     VARCHAR(30)   NOT NULL,
            defect_name     VARCHAR(120)  NOT NULL,
            severity        ENUM('minor','major','critical') NOT NULL DEFAULT 'minor',
            default_points  TINYINT UNSIGNED NOT NULL DEFAULT 1,
            is_active       TINYINT(1)    NOT NULL DEFAULT 1,
            created_at      TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (defect_id),
            UNIQUE KEY uq_org_defect_code (organization_id, defect_code),
            CONSTRAINT fk_wd_org FOREIGN KEY (organization_id) REFERENCES organizations (organization_id) ON DELETE RESTRICT
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
    `)

    await conn.query(`
        CREATE TABLE IF NOT EXISTS weaving_production_orders (
            production_order_id INT(11)       NOT NULL AUTO_INCREMENT,
            organization_id     INT UNSIGNED  NOT NULL,
            order_number        VARCHAR(30)   NOT NULL,
            construction_id     INT(11)       NOT NULL,
            sales_order_id      INT(11)       DEFAULT NULL,
            customer_id         INT(11)       DEFAULT NULL,
            loom_id             INT(11)       DEFAULT NULL,
            planned_qty         DECIMAL(12,2) NOT NULL,
            produced_qty        DECIMAL(12,2) NOT NULL DEFAULT 0.00,
            rejected_qty        DECIMAL(12,2) NOT NULL DEFAULT 0.00,
            unit                ENUM('meter','yard') NOT NULL DEFAULT 'meter',
            planned_warp_qty    DECIMAL(12,3) NOT NULL DEFAULT 0.000,
            planned_weft_qty    DECIMAL(12,3) NOT NULL DEFAULT 0.000,
            due_date            DATE          DEFAULT NULL,
            priority            ENUM('low','normal','high','urgent') NOT NULL DEFAULT 'normal',
            status              ENUM('draft','planned','released','in_progress','partially_produced','completed','cancelled') NOT NULL DEFAULT 'draft',
            target_selling_price DECIMAL(10,2) DEFAULT NULL,
            notes               VARCHAR(500)  DEFAULT NULL,
            created_by          INT(11)       DEFAULT NULL,
            released_at         DATETIME      DEFAULT NULL,
            completed_at        DATETIME      DEFAULT NULL,
            created_at          TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at          TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            PRIMARY KEY (production_order_id),
            UNIQUE KEY uq_org_wpo_number (organization_id, order_number),
            KEY idx_wpo_org_status_due (organization_id, status, due_date),
            KEY idx_wpo_org_loom (organization_id, loom_id, status),
            CONSTRAINT fk_wpo_org   FOREIGN KEY (organization_id) REFERENCES organizations (organization_id) ON DELETE RESTRICT,
            CONSTRAINT fk_wpo_const FOREIGN KEY (construction_id) REFERENCES fabric_constructions (construction_id) ON DELETE RESTRICT,
            CONSTRAINT fk_wpo_so    FOREIGN KEY (sales_order_id)  REFERENCES orders (order_id)               ON DELETE SET NULL,
            CONSTRAINT fk_wpo_cust  FOREIGN KEY (customer_id)     REFERENCES customers (customer_id)         ON DELETE SET NULL,
            CONSTRAINT fk_wpo_loom  FOREIGN KEY (loom_id)         REFERENCES weaving_looms (loom_id)         ON DELETE SET NULL,
            CONSTRAINT chk_wpo_qty  CHECK (planned_qty > 0 AND produced_qty >= 0 AND rejected_qty >= 0)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
    `)

    await conn.query(`
        CREATE TABLE IF NOT EXISTS weaving_beams (
            beam_id             INT(11)       NOT NULL AUTO_INCREMENT,
            organization_id     INT UNSIGNED  NOT NULL,
            beam_code           VARCHAR(40)   NOT NULL,
            production_order_id INT(11)       DEFAULT NULL,
            construction_id     INT(11)       DEFAULT NULL,
            loom_id             INT(11)       DEFAULT NULL,
            prep_date           DATE          NOT NULL,
            planned_length      DECIMAL(12,2) NOT NULL DEFAULT 0.00,
            actual_length       DECIMAL(12,2) NOT NULL DEFAULT 0.00,
            warp_yarn_lot_id    INT(11)       DEFAULT NULL,
            warp_qty_consumed   DECIMAL(12,3) NOT NULL DEFAULT 0.000,
            status              ENUM('prepared','assigned','in_use','completed','scrapped','returned') NOT NULL DEFAULT 'prepared',
            location            VARCHAR(80)   DEFAULT NULL,
            notes               VARCHAR(500)  DEFAULT NULL,
            created_at          TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at          TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            PRIMARY KEY (beam_id),
            UNIQUE KEY uq_org_beam_code (organization_id, beam_code),
            KEY idx_wb_org_status (organization_id, status),
            KEY idx_wb_org_order (organization_id, production_order_id),
            KEY idx_wb_org_loom (organization_id, loom_id, status),
            CONSTRAINT fk_wb_org   FOREIGN KEY (organization_id)     REFERENCES organizations (organization_id)            ON DELETE RESTRICT,
            CONSTRAINT fk_wb_order FOREIGN KEY (production_order_id) REFERENCES weaving_production_orders (production_order_id) ON DELETE SET NULL,
            CONSTRAINT fk_wb_const FOREIGN KEY (construction_id)     REFERENCES fabric_constructions (construction_id)  ON DELETE SET NULL,
            CONSTRAINT fk_wb_loom  FOREIGN KEY (loom_id)             REFERENCES weaving_looms (loom_id)                  ON DELETE SET NULL,
            CONSTRAINT fk_wb_lot   FOREIGN KEY (warp_yarn_lot_id)    REFERENCES yarn_lots (yarn_lot_id)                  ON DELETE SET NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
    `)

    await conn.query(`
        CREATE TABLE IF NOT EXISTS weaving_shift_entries (
            shift_entry_id       INT(11)       NOT NULL AUTO_INCREMENT,
            organization_id      INT UNSIGNED  NOT NULL,
            production_order_id  INT(11)       NOT NULL,
            loom_id              INT(11)       NOT NULL,
            beam_id              INT(11)       DEFAULT NULL,
            report_date          DATE          NOT NULL,
            shift_name           ENUM('A','B','C','DAY','NIGHT') NOT NULL DEFAULT 'A',
            operator_user_id     INT(11)       DEFAULT NULL,
            operator_name        VARCHAR(100)  NOT NULL,
            produced_qty         DECIMAL(12,2) NOT NULL DEFAULT 0.00,
            unit                 ENUM('meter','yard') NOT NULL DEFAULT 'meter',
            warp_consumed_qty    DECIMAL(12,3) NOT NULL DEFAULT 0.000,
            weft_consumed_qty    DECIMAL(12,3) NOT NULL DEFAULT 0.000,
            waste_qty            DECIMAL(12,3) NOT NULL DEFAULT 0.000,
            downtime_minutes     INT(11)       NOT NULL DEFAULT 0,
            downtime_reason      VARCHAR(200)  DEFAULT NULL,
            entry_type           ENUM('production','correction') NOT NULL DEFAULT 'production',
            corrects_entry_id    INT(11)       DEFAULT NULL,
            notes                VARCHAR(500)  DEFAULT NULL,
            created_by           INT(11)       DEFAULT NULL,
            created_at           TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (shift_entry_id),
            KEY idx_wse_org_order_date (organization_id, production_order_id, report_date),
            KEY idx_wse_org_loom_shift (organization_id, loom_id, report_date, shift_name),
            CONSTRAINT fk_wse_org   FOREIGN KEY (organization_id)     REFERENCES organizations (organization_id)            ON DELETE RESTRICT,
            CONSTRAINT fk_wse_order FOREIGN KEY (production_order_id) REFERENCES weaving_production_orders (production_order_id) ON DELETE RESTRICT,
            CONSTRAINT fk_wse_loom  FOREIGN KEY (loom_id)             REFERENCES weaving_looms (loom_id)                  ON DELETE RESTRICT,
            CONSTRAINT fk_wse_beam  FOREIGN KEY (beam_id)             REFERENCES weaving_beams (beam_id)                  ON DELETE SET NULL,
            CONSTRAINT fk_wse_corr  FOREIGN KEY (corrects_entry_id)   REFERENCES weaving_shift_entries (shift_entry_id)   ON DELETE SET NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
    `)

    await conn.query(`
        CREATE TABLE IF NOT EXISTS yarn_movements (
            movement_id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
            organization_id      INT UNSIGNED    NOT NULL,
            yarn_lot_id          INT(11)         NOT NULL,
            production_order_id  INT(11)         DEFAULT NULL,
            beam_id              INT(11)         DEFAULT NULL,
            shift_entry_id       INT(11)         DEFAULT NULL,
            movement_type        ENUM('receipt','issue','return','adjustment','wastage') NOT NULL,
            quantity             DECIMAL(12,3)   NOT NULL,
            unit                 ENUM('kg','cone','bag','lb') NOT NULL DEFAULT 'kg',
            unit_cost            DECIMAL(12,2)   DEFAULT NULL,
            source_location      VARCHAR(80)     DEFAULT NULL,
            destination_location VARCHAR(80)     DEFAULT NULL,
            reference_doc        VARCHAR(80)     DEFAULT NULL,
            idempotency_key      VARCHAR(100)    DEFAULT NULL,
            reason               VARCHAR(300)    DEFAULT NULL,
            actor_user_id        INT(11)         DEFAULT NULL,
            actor_username       VARCHAR(100)    DEFAULT NULL,
            created_at           TIMESTAMP       NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (movement_id),
            UNIQUE KEY uq_org_yarn_idem (organization_id, idempotency_key),
            KEY idx_ym_org_lot (organization_id, yarn_lot_id, created_at),
            KEY idx_ym_org_order (organization_id, production_order_id),
            KEY idx_ym_org_beam (organization_id, beam_id),
            CONSTRAINT fk_ym_org   FOREIGN KEY (organization_id)     REFERENCES organizations (organization_id)            ON DELETE RESTRICT,
            CONSTRAINT fk_ym_lot   FOREIGN KEY (yarn_lot_id)         REFERENCES yarn_lots (yarn_lot_id)                  ON DELETE RESTRICT,
            CONSTRAINT fk_ym_order FOREIGN KEY (production_order_id) REFERENCES weaving_production_orders (production_order_id) ON DELETE SET NULL,
            CONSTRAINT fk_ym_beam  FOREIGN KEY (beam_id)             REFERENCES weaving_beams (beam_id)                  ON DELETE SET NULL,
            CONSTRAINT fk_ym_shift FOREIGN KEY (shift_entry_id)      REFERENCES weaving_shift_entries (shift_entry_id)   ON DELETE SET NULL,
            CONSTRAINT chk_ym_qty  CHECK (quantity <> 0)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
    `)

    await conn.query(`
        CREATE TABLE IF NOT EXISTS weaving_cost_entries (
            cost_entry_id       INT(11)       NOT NULL AUTO_INCREMENT,
            organization_id     INT UNSIGNED  NOT NULL,
            production_order_id INT(11)       NOT NULL,
            cost_type           ENUM('labor','overhead','power','sizing','other') NOT NULL DEFAULT 'labor',
            amount              DECIMAL(12,2) NOT NULL,
            description         VARCHAR(255)  DEFAULT NULL,
            incurred_date       DATE          NOT NULL,
            recorded_by         INT(11)       DEFAULT NULL,
            created_at          TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (cost_entry_id),
            KEY idx_wce_org_order (organization_id, production_order_id),
            CONSTRAINT fk_wce_org   FOREIGN KEY (organization_id)     REFERENCES organizations (organization_id)            ON DELETE RESTRICT,
            CONSTRAINT fk_wce_order FOREIGN KEY (production_order_id) REFERENCES weaving_production_orders (production_order_id) ON DELETE RESTRICT,
            CONSTRAINT chk_wce_amt  CHECK (amount >= 0)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
    `)

    await conn.query(`
        CREATE TABLE IF NOT EXISTS weaving_grey_rolls (
            roll_id             INT(11)       NOT NULL AUTO_INCREMENT,
            organization_id     INT UNSIGNED  NOT NULL,
            roll_code           VARCHAR(40)   NOT NULL,
            production_order_id INT(11)       NOT NULL,
            construction_id     INT(11)       NOT NULL,
            loom_id             INT(11)       DEFAULT NULL,
            beam_id             INT(11)       DEFAULT NULL,
            shift_entry_id      INT(11)       DEFAULT NULL,
            product_id          INT(11)       DEFAULT NULL,
            measured_length     DECIMAL(12,2) NOT NULL,
            weight_kg           DECIMAL(10,3) DEFAULT NULL,
            unit                ENUM('meter','yard') NOT NULL DEFAULT 'meter',
            warehouse_location  VARCHAR(80)   DEFAULT NULL,
            inspection_status   ENUM('uninspected','accepted','hold','rework','rejected') NOT NULL DEFAULT 'uninspected',
            grade               ENUM('pending','A','B','C','Reject') NOT NULL DEFAULT 'pending',
            unit_cost_snapshot  DECIMAL(10,2) DEFAULT NULL,
            than_id             INT(11)       DEFAULT NULL,
            received_by         INT(11)       DEFAULT NULL,
            received_at         TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at          TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            PRIMARY KEY (roll_id),
            UNIQUE KEY uq_org_grey_roll_code (organization_id, roll_code),
            KEY idx_wgr_org_order (organization_id, production_order_id),
            KEY idx_wgr_org_qc (organization_id, inspection_status),
            KEY idx_wgr_than (organization_id, than_id),
            CONSTRAINT fk_wgr_org   FOREIGN KEY (organization_id)     REFERENCES organizations (organization_id)            ON DELETE RESTRICT,
            CONSTRAINT fk_wgr_order FOREIGN KEY (production_order_id) REFERENCES weaving_production_orders (production_order_id) ON DELETE RESTRICT,
            CONSTRAINT fk_wgr_const FOREIGN KEY (construction_id)     REFERENCES fabric_constructions (construction_id)  ON DELETE RESTRICT,
            CONSTRAINT fk_wgr_loom  FOREIGN KEY (loom_id)             REFERENCES weaving_looms (loom_id)                  ON DELETE SET NULL,
            CONSTRAINT fk_wgr_beam  FOREIGN KEY (beam_id)             REFERENCES weaving_beams (beam_id)                  ON DELETE SET NULL,
            CONSTRAINT fk_wgr_shift FOREIGN KEY (shift_entry_id)      REFERENCES weaving_shift_entries (shift_entry_id)   ON DELETE SET NULL,
            CONSTRAINT fk_wgr_prod  FOREIGN KEY (product_id)          REFERENCES products (product_id)                    ON DELETE SET NULL,
            CONSTRAINT fk_wgr_than  FOREIGN KEY (than_id)             REFERENCES thans (than_id)                          ON DELETE SET NULL,
            CONSTRAINT chk_wgr_len  CHECK (measured_length > 0)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
    `)

    await conn.query(`
        CREATE TABLE IF NOT EXISTS weaving_roll_inspections (
            inspection_id       INT(11)       NOT NULL AUTO_INCREMENT,
            organization_id     INT UNSIGNED  NOT NULL,
            roll_id             INT(11)       NOT NULL,
            inspector_user_id   INT(11)       DEFAULT NULL,
            inspector_name      VARCHAR(100)  NOT NULL,
            inspection_date     DATE          NOT NULL,
            method              VARCHAR(60)   NOT NULL DEFAULT 'Visual / Point Check',
            measured_qty        DECIMAL(12,2) NOT NULL,
            defect_summary_json JSON          DEFAULT NULL,
            total_defects       INT(11)       NOT NULL DEFAULT 0,
            grade               ENUM('A','B','C','Reject') NOT NULL DEFAULT 'A',
            disposition         ENUM('accepted','hold','rework','rejected') NOT NULL DEFAULT 'accepted',
            notes               VARCHAR(500)  DEFAULT NULL,
            created_at          TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (inspection_id),
            KEY idx_wri_org_roll (organization_id, roll_id, created_at),
            KEY idx_wri_org_disp (organization_id, disposition),
            CONSTRAINT fk_wri_org  FOREIGN KEY (organization_id) REFERENCES organizations (organization_id) ON DELETE RESTRICT,
            CONSTRAINT fk_wri_roll FOREIGN KEY (roll_id)         REFERENCES weaving_grey_rolls (roll_id)  ON DELETE RESTRICT
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
    `)

    // Extend `thans` cleanly for weaving output traceability without affecting trader bales
    await conn.query(`
        ALTER TABLE thans
            ADD COLUMN IF NOT EXISTS stock_source    ENUM('trader_bale','weaving_grey') NOT NULL DEFAULT 'trader_bale',
            ADD COLUMN IF NOT EXISTS weaving_roll_id INT(11) DEFAULT NULL;
    `)
    await conn.query(`
        ALTER TABLE thans
            ADD KEY IF NOT EXISTS idx_thans_org_source (organization_id, stock_source, status),
            ADD KEY IF NOT EXISTS idx_thans_weaving_roll (organization_id, weaving_roll_id);
    `)

    log('[migrate] 012_weaving_vertical: completed!')
}
