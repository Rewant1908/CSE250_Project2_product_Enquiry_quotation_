// 015_processing_vertical.js — Fabric processing vertical (bleaching, dyeing, printing, finishing …)
//
// Every process that takes fabric in and gives fabric back runs on one lot engine:
//   process_lots           lot card: what process, in-house or at which job worker, expected loss
//   process_lot_inputs     rolls issued to the lot, with their cost frozen at issue
//   process_receipts       each delivery back from the process (partial deliveries allowed)
//   process_lot_outputs    finished rolls; each one is also a `thans` row, so it can be sold or
//                          issued to the next process
//   process_cost_entries   dyes, chemicals, labour, power, freight …

const TABLE = 'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci'

export async function up(conn, { log = console.log } = {}) {
    log('[migrate] 015_processing_vertical: creating fabric processing schema...')

    await conn.query(`
        CREATE TABLE IF NOT EXISTS process_lots (
            lot_id               INT(11)       NOT NULL AUTO_INCREMENT,
            organization_id      INT UNSIGNED  NOT NULL,
            lot_number           VARCHAR(30)   NOT NULL,
            process_type         VARCHAR(30)   NOT NULL,
            execution            ENUM('in_house','job_work') NOT NULL DEFAULT 'in_house',
            supplier_id          INT(11)       DEFAULT NULL COMMENT 'Job worker',
            challan_no           VARCHAR(60)   DEFAULT NULL COMMENT 'Outward delivery challan',
            machine              VARCHAR(80)   DEFAULT NULL,
            target_color         VARCHAR(80)   DEFAULT NULL,
            target_design        VARCHAR(120)  DEFAULT NULL,
            expected_loss_pct    DECIMAL(5,2)  NOT NULL DEFAULT 0.00,
            job_rate             DECIMAL(10,2) NOT NULL DEFAULT 0.00,
            job_rate_basis       ENUM('issued','received') NOT NULL DEFAULT 'received',
            target_selling_price DECIMAL(10,2) DEFAULT NULL,
            issue_date           DATE          NOT NULL,
            due_date             DATE          DEFAULT NULL,
            status               ENUM('in_process','partially_received','closed','cancelled') NOT NULL DEFAULT 'in_process',
            final_loss_pct       DECIMAL(6,2)  DEFAULT NULL,
            final_cost_per_meter DECIMAL(10,2) DEFAULT NULL,
            loss_reason          VARCHAR(300)  DEFAULT NULL,
            idempotency_key      VARCHAR(100)  DEFAULT NULL,
            notes                VARCHAR(500)  DEFAULT NULL,
            created_by           INT(11)       DEFAULT NULL,
            closed_at            DATETIME      DEFAULT NULL,
            created_at           TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at           TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            PRIMARY KEY (lot_id),
            UNIQUE KEY uq_org_plot_number (organization_id, lot_number),
            UNIQUE KEY uq_org_plot_idem (organization_id, idempotency_key),
            KEY idx_plot_org_type_status (organization_id, process_type, status),
            CONSTRAINT fk_plot_org      FOREIGN KEY (organization_id) REFERENCES organizations (organization_id) ON DELETE RESTRICT,
            CONSTRAINT fk_plot_supplier FOREIGN KEY (supplier_id)     REFERENCES suppliers (supplier_id)         ON DELETE RESTRICT,
            CONSTRAINT chk_plot_loss    CHECK (expected_loss_pct >= 0 AND expected_loss_pct < 100 AND job_rate >= 0)
        ) ${TABLE}`)

    await conn.query(`
        CREATE TABLE IF NOT EXISTS process_lot_inputs (
            input_id        INT(11)       NOT NULL AUTO_INCREMENT,
            organization_id INT UNSIGNED  NOT NULL,
            lot_id          INT(11)       NOT NULL,
            than_id         INT(11)       NOT NULL,
            issued_meters   DECIMAL(10,2) NOT NULL,
            returned_meters DECIMAL(10,2) NOT NULL DEFAULT 0.00,
            cost_per_meter  DECIMAL(10,2) NOT NULL,
            PRIMARY KEY (input_id),
            UNIQUE KEY uq_plot_input_than (lot_id, than_id),
            KEY idx_pli_org_than (organization_id, than_id),
            CONSTRAINT fk_pli_org  FOREIGN KEY (organization_id) REFERENCES organizations (organization_id) ON DELETE RESTRICT,
            CONSTRAINT fk_pli_lot  FOREIGN KEY (lot_id)  REFERENCES process_lots (lot_id) ON DELETE RESTRICT,
            CONSTRAINT fk_pli_than FOREIGN KEY (than_id) REFERENCES thans (than_id)       ON DELETE RESTRICT,
            CONSTRAINT chk_pli_qty CHECK (issued_meters > 0 AND returned_meters >= 0 AND returned_meters <= issued_meters)
        ) ${TABLE}`)

    await conn.query(`
        CREATE TABLE IF NOT EXISTS process_receipts (
            receipt_id      INT(11)      NOT NULL AUTO_INCREMENT,
            organization_id INT UNSIGNED NOT NULL,
            lot_id          INT(11)      NOT NULL,
            receipt_date    DATE         NOT NULL,
            document_no     VARCHAR(60)  DEFAULT NULL COMMENT 'Job worker delivery challan',
            idempotency_key VARCHAR(100) DEFAULT NULL,
            received_by     INT(11)      DEFAULT NULL,
            created_at      TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (receipt_id),
            UNIQUE KEY uq_org_prec_idem (organization_id, idempotency_key),
            KEY idx_prec_org_lot (organization_id, lot_id),
            CONSTRAINT fk_prec_org FOREIGN KEY (organization_id) REFERENCES organizations (organization_id) ON DELETE RESTRICT,
            CONSTRAINT fk_prec_lot FOREIGN KEY (lot_id) REFERENCES process_lots (lot_id) ON DELETE RESTRICT
        ) ${TABLE}`)

    await conn.query(`
        CREATE TABLE IF NOT EXISTS process_lot_outputs (
            output_id       INT(11)       NOT NULL AUTO_INCREMENT,
            organization_id INT UNSIGNED  NOT NULL,
            lot_id          INT(11)       NOT NULL,
            receipt_id      INT(11)       NOT NULL,
            than_id         INT(11)       NOT NULL,
            received_meters DECIMAL(10,2) NOT NULL,
            grade           ENUM('A','B','C','Reject') NOT NULL DEFAULT 'A',
            disposition     ENUM('accepted','hold','rejected') NOT NULL DEFAULT 'accepted',
            qc_notes        VARCHAR(300)  DEFAULT NULL,
            PRIMARY KEY (output_id),
            UNIQUE KEY uq_plo_than (than_id),
            KEY idx_plo_org_lot (organization_id, lot_id),
            CONSTRAINT fk_plo_org     FOREIGN KEY (organization_id) REFERENCES organizations (organization_id) ON DELETE RESTRICT,
            CONSTRAINT fk_plo_lot     FOREIGN KEY (lot_id)     REFERENCES process_lots (lot_id)         ON DELETE RESTRICT,
            CONSTRAINT fk_plo_receipt FOREIGN KEY (receipt_id) REFERENCES process_receipts (receipt_id) ON DELETE RESTRICT,
            CONSTRAINT fk_plo_than    FOREIGN KEY (than_id)    REFERENCES thans (than_id)               ON DELETE RESTRICT,
            CONSTRAINT chk_plo_qty    CHECK (received_meters > 0)
        ) ${TABLE}`)

    await conn.query(`
        CREATE TABLE IF NOT EXISTS process_cost_entries (
            cost_entry_id   INT(11)       NOT NULL AUTO_INCREMENT,
            organization_id INT UNSIGNED  NOT NULL,
            lot_id          INT(11)       NOT NULL,
            cost_type       ENUM('dyes_chemicals','labor','power_steam','freight','overhead','other') NOT NULL,
            amount          DECIMAL(12,2) NOT NULL,
            description     VARCHAR(255)  DEFAULT NULL,
            recorded_by     INT(11)       DEFAULT NULL,
            created_at      TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (cost_entry_id),
            KEY idx_pce_org_lot (organization_id, lot_id),
            CONSTRAINT fk_pce_org FOREIGN KEY (organization_id) REFERENCES organizations (organization_id) ON DELETE RESTRICT,
            CONSTRAINT fk_pce_lot FOREIGN KEY (lot_id) REFERENCES process_lots (lot_id) ON DELETE RESTRICT,
            CONSTRAINT chk_pce_amt CHECK (amount > 0)
        ) ${TABLE}`)

    await conn.query(`
        ALTER TABLE thans
            MODIFY COLUMN stock_source ENUM('trader_bale','weaving_grey','processed') NOT NULL DEFAULT 'trader_bale'`)

    log('[migrate] 015_processing_vertical: completed!')
}
