// 011_saas_billing.js — SaaS Subscription Billing & Plan Checkout History (Khalti / eSewa / Bank)

export async function up(conn, { log = console.log } = {}) {
    log('[migrate] 011_saas_billing: adding plan_expires_at and creating saas_billing_invoices...')

    await conn.query(`
        ALTER TABLE organizations
            ADD COLUMN IF NOT EXISTS plan_expires_at DATETIME DEFAULT NULL;
    `)

    await conn.query(`
        CREATE TABLE IF NOT EXISTS saas_billing_invoices (
            billing_id      INT UNSIGNED  NOT NULL AUTO_INCREMENT,
            organization_id INT UNSIGNED  NOT NULL,
            billing_number  VARCHAR(30)   NOT NULL,
            plan            ENUM('starter','growth','enterprise') NOT NULL,
            billing_cycle   ENUM('monthly','annual') NOT NULL DEFAULT 'monthly',
            amount          DECIMAL(12,2) NOT NULL DEFAULT 0.00,
            currency        VARCHAR(10)   NOT NULL DEFAULT 'NPR',
            payment_gateway ENUM('khalti','esewa','bank_transfer','manual') NOT NULL DEFAULT 'khalti',
            gateway_pidx    VARCHAR(128)  DEFAULT NULL,
            gateway_txn_id  VARCHAR(128)  DEFAULT NULL,
            status          ENUM('pending','paid','failed','cancelled') NOT NULL DEFAULT 'pending',
            period_start    DATE          NOT NULL,
            period_end      DATE          NOT NULL,
            notes           VARCHAR(500)  DEFAULT NULL,
            paid_at         DATETIME      DEFAULT NULL,
            created_at      TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (billing_id),
            UNIQUE KEY uq_saas_billing_no (billing_number),
            KEY idx_sb_org_created (organization_id, created_at),
            KEY idx_sb_pidx (gateway_pidx),
            CONSTRAINT fk_sb_org FOREIGN KEY (organization_id) REFERENCES organizations (organization_id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
    `)

    log('[migrate] 011_saas_billing: completed!')
}
