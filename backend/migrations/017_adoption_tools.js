// 017_adoption_tools.js — opening-stock import, floor jobs and safe retries for phone entry

export async function up(conn, { log = console.log } = {}) {
    await conn.query(`
        CREATE TABLE IF NOT EXISTS import_batches (
            batch_id        INT(11)      NOT NULL AUTO_INCREMENT,
            organization_id INT UNSIGNED NOT NULL,
            import_type     VARCHAR(20)  NOT NULL,
            file_name       VARCHAR(200) DEFAULT NULL,
            row_count       INT(11)      NOT NULL,
            imported_by     VARCHAR(100) DEFAULT NULL,
            created_at      TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (batch_id),
            KEY idx_ib_org (organization_id, created_at),
            CONSTRAINT fk_ib_org FOREIGN KEY (organization_id) REFERENCES organizations (organization_id) ON DELETE RESTRICT
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`)
    await conn.query(`
        ALTER TABLE thans MODIFY COLUMN stock_source
            ENUM('trader_bale','weaving_grey','processed','opening_stock') NOT NULL DEFAULT 'trader_bale'`)
    await conn.query(`
        ALTER TABLE organization_members
            ADD COLUMN IF NOT EXISTS floor_jobs VARCHAR(120) DEFAULT NULL COMMENT 'Comma list; NULL = all jobs'`)
    await conn.query(`
        ALTER TABLE weaving_grey_rolls
            ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(100) DEFAULT NULL,
            ADD UNIQUE KEY IF NOT EXISTS uq_org_wgr_idem (organization_id, idempotency_key)`)
    log('[migrate] 017_adoption_tools: completed!')
}
