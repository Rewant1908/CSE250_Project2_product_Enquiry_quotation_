// backend/services/moduleService.js
// Per-organization module switches, so a mill can start with one department.
// Everything is on by default; only "off" is stored. Switching a process off hides it and stops
// new work, and is refused while work is still open so nothing gets stranded.

import { WeavingError as DomainError } from './weaving/weavingCommon.js';
import { PROCESSES } from './processing/processCatalogue.js';
import { recordAudit } from './auditService.js';

const PREFIX = 'module_off:';

export const MODULES = Object.freeze([
    ...PROCESSES.filter((p) => p.engine).map((p) => ({ code: p.code, name: p.name, group: 'Manufacturing' })),
    { code: 'purchasing', name: 'Suppliers & bale intake', group: 'Office' },
    { code: 'sales', name: 'Sales, retailers & quotations', group: 'Office' },
    { code: 'insights', name: 'Dead stock & analytics', group: 'Office' },
    { code: 'ai_agents', name: 'AI agents', group: 'Office' },
]);

export async function getModulesOff(db, orgId) {
    const rows = await db.query(
        `SELECT setting_key FROM app_settings
         WHERE organization_id = ? AND setting_key LIKE 'module_off:%' AND setting_value = '1'`,
        [orgId]
    );
    return new Set(rows.map((r) => r.setting_key.slice(PREFIX.length)));
}

export async function listModules(db, orgId) {
    const off = await getModulesOff(db, orgId);
    return MODULES.map((m) => ({ ...m, is_on: !off.has(m.code) }));
}

export async function assertModuleOn(db, orgId, code) {
    if ((await getModulesOff(db, orgId)).has(code)) {
        const name = MODULES.find((m) => m.code === code)?.name || code;
        throw new DomainError(`${name} is switched off for this organization`, 403, 'MODULE_OFF');
    }
}

export async function setModule(pool, orgId, code, isOn, actor = {}) {
    const mod = MODULES.find((m) => m.code === code);
    if (!mod) throw new DomainError('Unknown module', 404);
    if (typeof isOn !== 'boolean') throw new DomainError('is_on must be true or false', 400);

    if (!isOn && mod.group === 'Manufacturing') {
        const [{ n }] = code === 'weaving'
            ? await pool.query(
                `SELECT COUNT(*) AS n FROM weaving_production_orders
                 WHERE organization_id = ? AND status NOT IN ('completed','cancelled')`, [orgId])
            : await pool.query(
                `SELECT COUNT(*) AS n FROM process_lots
                 WHERE organization_id = ? AND process_type = ? AND status IN ('in_process','partially_received')`, [orgId, code]);
        if (Number(n) > 0) {
            throw new DomainError(`${mod.name} still has ${n} open job(s). Finish or cancel them first`, 409, 'MODULE_HAS_OPEN_WORK');
        }
    }
    await pool.query(
        `INSERT INTO app_settings (organization_id, setting_key, setting_value) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)`,
        [orgId, PREFIX + code, isOn ? '0' : '1']
    );
    await recordAudit(pool, {
        orgId, userId: actor.user_id, username: actor.username, ipAddress: actor.ipAddress,
        action: `setup.module.${isOn ? 'on' : 'off'}`, resourceType: 'module', resourceId: code,
    });
    return listModules(pool, orgId);
}
