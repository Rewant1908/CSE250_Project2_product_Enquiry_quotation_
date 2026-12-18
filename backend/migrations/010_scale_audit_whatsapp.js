// 010_scale_audit_whatsapp.js — Milestone 4: Audit Log Trail & Per-Tenant WhatsApp Cloud Config

export async function up(conn, { log = console.log } = {}) {
    log('[migrate] 010_scale_audit_whatsapp: creating audit_logs and adding WhatsApp org columns...')

    await conn.query(`
        CREATE TABLE IF NOT EXISTS audit_logs (
            audit_id        BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
            organization_id INT UNSIGNED    NOT NULL,
            user_id         INT(11)         DEFAULT NULL,
            username        VARCHAR(100)    DEFAULT NULL,
            action          VARCHAR(80)     NOT NULL,
            resource_type   VARCHAR(60)     NOT NULL,
            resource_id     VARCHAR(64)     DEFAULT NULL,
            details_json    JSON            DEFAULT NULL,
            ip_address      VARCHAR(64)     DEFAULT NULL,
            created_at      TIMESTAMP       NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (audit_id),
            KEY idx_audit_org_time (organization_id, created_at),
            KEY idx_audit_org_res  (organization_id, resource_type),
            CONSTRAINT fk_audit_org FOREIGN KEY (organization_id) REFERENCES organizations (organization_id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
    `)

    await conn.query(`
        ALTER TABLE organizations
            ADD COLUMN IF NOT EXISTS whatsapp_phone_number_id VARCHAR(64)  DEFAULT NULL,
            ADD COLUMN IF NOT EXISTS whatsapp_verify_token    VARCHAR(128) DEFAULT NULL,
            ADD COLUMN IF NOT EXISTS whatsapp_token_enc       TEXT         DEFAULT NULL;
    `)

    await conn.query(`
        ALTER TABLE organizations
            ADD KEY IF NOT EXISTS idx_org_wa_phone_id (whatsapp_phone_number_id);
    `)

    log('[migrate] 010_scale_audit_whatsapp: completed!')
}
