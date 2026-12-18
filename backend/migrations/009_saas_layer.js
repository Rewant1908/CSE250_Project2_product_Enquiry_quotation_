// 009_saas_layer.js — Milestone 3 SaaS Layer: Plans, Branding, Usage Metering & Team Invitations

export async function up(conn, { log = console.log } = {}) {
    log('[migrate] 009_saas_layer: upgrading organizations and creating organization_invitations...')

    await conn.query(`
        ALTER TABLE organizations
            ADD COLUMN IF NOT EXISTS plan                ENUM('starter','growth','enterprise') NOT NULL DEFAULT 'starter',
            ADD COLUMN IF NOT EXISTS invoice_prefix      VARCHAR(16) NOT NULL DEFAULT 'KTI',
            ADD COLUMN IF NOT EXISTS logo_url            VARCHAR(500) DEFAULT NULL,
            ADD COLUMN IF NOT EXISTS max_users           INT NOT NULL DEFAULT 10,
            ADD COLUMN IF NOT EXISTS max_ai_messages_mo  INT NOT NULL DEFAULT 500,
            ADD COLUMN IF NOT EXISTS ai_messages_used_mo INT NOT NULL DEFAULT 0,
            ADD COLUMN IF NOT EXISTS usage_period        VARCHAR(7) DEFAULT NULL;
    `)

    await conn.query(`
        CREATE TABLE IF NOT EXISTS organization_invitations (
            invite_id       INT UNSIGNED NOT NULL AUTO_INCREMENT,
            organization_id INT UNSIGNED NOT NULL,
            email           VARCHAR(150) NOT NULL,
            role            ENUM('admin','staff','dealer') NOT NULL DEFAULT 'dealer',
            token           VARCHAR(128) NOT NULL,
            invited_by      INT(11)      DEFAULT NULL,
            status          ENUM('pending','accepted','revoked') NOT NULL DEFAULT 'pending',
            expires_at      DATETIME     NOT NULL,
            created_at      TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (invite_id),
            UNIQUE KEY uq_invite_token (token),
            KEY idx_invite_org_status (organization_id, status),
            CONSTRAINT fk_invite_org FOREIGN KEY (organization_id) REFERENCES organizations (organization_id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
    `)

    log('[migrate] 009_saas_layer: completed!')
}
