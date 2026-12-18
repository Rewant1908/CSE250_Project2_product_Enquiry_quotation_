// backend/services/weaving/weavingCommon.js
// Shared transactional helpers, error class, and per-tenant weaving configuration.

export class WeavingError extends Error {
    constructor(message, status = 400, code = 'WEAVING_ERROR', details = null) {
        super(message);
        this.name = 'WeavingError';
        this.status = status;
        this.code = code;
        this.details = details;
    }
}

export async function withTransaction(pool, fn) {
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        const result = await fn(conn);
        await conn.commit();
        return result;
    } catch (err) {
        try {
            await conn.rollback();
        } catch {
            // ignore rollback error if connection lost
        }
        throw err;
    } finally {
        conn.release();
    }
}

export function assertPositiveNumber(value, fieldName) {
    const num = Number(value);
    if (!Number.isFinite(num) || num <= 0) {
        throw new WeavingError(`${fieldName} must be a finite number greater than 0`, 400, 'INVALID_NUMBER');
    }
    return num;
}

export function assertNonNegativeNumber(value, fieldName) {
    const num = Number(value);
    if (!Number.isFinite(num) || num < 0) {
        throw new WeavingError(`${fieldName} must be a finite number >= 0`, 400, 'INVALID_NUMBER');
    }
    return num;
}

export function toDateOnly(value, fallbackToday = true) {
    if (!value) {
        return fallbackToday ? new Date().toISOString().slice(0, 10) : null;
    }
    if (value instanceof Date) {
        if (Number.isNaN(value.getTime())) return fallbackToday ? new Date().toISOString().slice(0, 10) : null;
        return value.toISOString().slice(0, 10);
    }
    const str = String(value).trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
        return str.slice(0, 10);
    }
    const parsed = new Date(str);
    if (Number.isNaN(parsed.getTime())) {
        throw new WeavingError(`Invalid date value: ${value}`, 400, 'INVALID_DATE');
    }
    return parsed.toISOString().slice(0, 10);
}

export function roundNum(val, decimals = 2) {
    const n = Number(val || 0);
    if (!Number.isFinite(n)) return 0;
    const factor = 10 ** decimals;
    return Math.round((n + Number.EPSILON) * factor) / factor;
}

export const DEFAULT_WEAVING_POLICY = Object.freeze({
    sell_uninspected_grey: false,
    allow_concurrent_beam: false,
    allow_complete_with_hold_rework: false,
});

export async function getWeavingPolicy(conn, orgId) {
    const rows = await conn.query(
        `SELECT setting_key, setting_value
         FROM app_settings
         WHERE organization_id = ?
           AND setting_key IN ('weaving_sell_uninspected', 'weaving_allow_concurrent_beam', 'weaving_allow_complete_with_hold')`,
        [orgId]
    );
    const map = new Map(rows.map((r) => [r.setting_key, r.setting_value]));
    return {
        sell_uninspected_grey: map.get('weaving_sell_uninspected') === '1',
        allow_concurrent_beam: map.get('weaving_allow_concurrent_beam') === '1',
        allow_complete_with_hold_rework: map.get('weaving_allow_complete_with_hold') === '1',
    };
}

export async function setWeavingPolicy(conn, orgId, updates = {}) {
    const pairs = [];
    if (updates.sell_uninspected_grey !== undefined) {
        pairs.push(['weaving_sell_uninspected', updates.sell_uninspected_grey ? '1' : '0']);
    }
    if (updates.allow_concurrent_beam !== undefined) {
        pairs.push(['weaving_allow_concurrent_beam', updates.allow_concurrent_beam ? '1' : '0']);
    }
    if (updates.allow_complete_with_hold_rework !== undefined) {
        pairs.push(['weaving_allow_complete_with_hold', updates.allow_complete_with_hold_rework ? '1' : '0']);
    }
    for (const [key, value] of pairs) {
        await conn.query(
            `INSERT INTO app_settings (organization_id, setting_key, setting_value)
             VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)`,
            [orgId, key, value]
        );
    }
    return getWeavingPolicy(conn, orgId);
}
