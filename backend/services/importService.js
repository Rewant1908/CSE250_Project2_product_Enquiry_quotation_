// backend/services/importService.js
// Opening data import. The browser reads the spreadsheet; every rule is checked here.
// All or nothing: one bad row and nothing is saved, so a half-loaded file can never happen.

import { recordAudit } from './auditService.js';
import { invalidatePortalCaches } from './cacheInvalidation.js';
import { lengthToMeters, rateToPerMeter } from './units.js';
import { WeavingError as DomainError, withTransaction } from './weaving/weavingCommon.js';

const MAX_ROWS = 2000;
const UNITS = { m: 'meter', mtr: 'meter', mtrs: 'meter', meter: 'meter', meters: 'meter', metre: 'meter', metres: 'meter', yd: 'yard', yds: 'yard', yard: 'yard', yards: 'yard' };
const YARN_UNITS = { kg: 'kg', kgs: 'kg', cone: 'cone', cones: 'cone', bag: 'bag', bags: 'bag', lb: 'lb', lbs: 'lb' };

const str = (key, label, max, extra = {}) => ({ key, label, max, type: 'text', ...extra });
const num = (key, label, extra = {}) => ({ key, label, type: 'number', min: 0, max: 99999999, ...extra });

export const IMPORT_TYPES = Object.freeze({
    rolls: {
        name: 'Fabric rolls',
        fields: [
            str('roll_code', 'Roll no', 40, { required: true, aliases: ['roll', 'roll code', 'than no', 'than code', 'piece no'] }),
            str('fabric', 'Fabric', 100, { required: true, aliases: ['quality', 'fabric type', 'item'] }),
            num('length', 'Length', { required: true, positive: true, aliases: ['qty', 'quantity', 'meters', 'metres', 'mtrs'] }),
            { key: 'unit', label: 'Unit', type: 'choice', choices: UNITS, required: true, aliases: ['uom'] },
            num('cost', 'Cost rate', { required: true, aliases: ['cost', 'purchase rate', 'cost per unit'] }),
            num('price', 'Selling rate', { required: true, positive: true, aliases: ['price', 'sale rate', 'rate', 'selling price'] }),
            str('color', 'Colour', 80, { aliases: ['color', 'shade'] }),
            str('design', 'Design', 120, { aliases: ['design no'] }),
            str('shade_lot', 'Shade lot', 40, { aliases: ['lot no', 'dye lot'] }),
            num('width', 'Width (inches)', { max: 999, aliases: ['width'] }),
            num('gsm', 'GSM', { max: 5000 }),
            str('location', 'Rack', 80, { aliases: ['location', 'godown', 'warehouse'] }),
        ],
        example: ['R-001', 'Cotton Poplin 60x60', 120.5, 'metre', 52, 70, 'Grey', '', '', 58, 120, 'Rack A1'],
    },
    customers: {
        name: 'Customers',
        fields: [
            str('shop_name', 'Customer name', 150, { required: true, aliases: ['party', 'party name', 'shop name', 'name', 'ledger name'] }),
            str('contact', 'Contact person', 150, { aliases: ['contact'] }),
            str('phone', 'Phone', 20, { aliases: ['mobile', 'phone no', 'mobile no'] }),
            str('city', 'City', 150, { aliases: ['market', 'place', 'location'] }),
            str('gst', 'GST / VAT no', 50, { aliases: ['gstin', 'gst no', 'vat no', 'pan'] }),
            num('credit_limit', 'Credit limit'),
            num('credit_days', 'Credit days', { max: 365, integer: true }),
            num('balance', 'Balance they owe', { aliases: ['opening balance', 'outstanding', 'balance', 'closing balance'] }),
        ],
        example: ['Shree Textiles', 'Ramesh', '9800000000', 'Surat', '', 500000, 45, 125000],
    },
    suppliers: {
        name: 'Suppliers & job workers',
        fields: [
            str('supplier_name', 'Supplier name', 150, { required: true, aliases: ['party', 'party name', 'name', 'mill name'] }),
            str('factory', 'Factory', 150, { aliases: ['factory name'] }),
            str('specialization', 'What they do', 150, { aliases: ['product', 'speciality', 'work type'] }),
        ],
        example: ['Laxmi Dye House', 'Unit 2', 'Reactive dyeing'],
    },
    yarn: {
        name: 'Yarn stock',
        fields: [
            str('lot_code', 'Lot no', 60, { required: true, aliases: ['lot', 'lot code'] }),
            str('spec_code', 'Yarn code', 40, { required: true, aliases: ['code', 'yarn spec'] }),
            str('yarn_name', 'Yarn name', 140, { required: true, aliases: ['yarn', 'description'] }),
            str('count', 'Count', 40, { required: true, aliases: ['yarn count'] }),
            num('qty', 'Quantity', { required: true, positive: true, decimals: 3, aliases: ['qty', 'weight', 'net weight'] }),
            { key: 'unit', label: 'Unit', type: 'choice', choices: YARN_UNITS, required: true, aliases: ['uom'] },
            num('cost', 'Cost rate', { aliases: ['cost', 'rate'] }),
            str('location', 'Rack', 80, { aliases: ['location', 'godown', 'warehouse'] }),
        ],
        example: ['YL-01', '30S-CTN', 'Cotton combed 30s', '30s', 250, 'kg', 240, 'Yarn store'],
    },
});

export const describeImports = () =>
    Object.entries(IMPORT_TYPES).map(([code, t]) => ({
        code, name: t.name, example: t.example, columns: t.fields.map((f) => ({ label: f.label, required: Boolean(f.required) })),
    }));

const normal = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const isBlank = (v) => v === null || v === undefined || String(v).trim() === '';

function parseNumber(raw) {
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
    const s = String(raw).trim();
    // Accept 1200.50, 1,200.50 and 1,20,000. Reject "12m", "1.200,50" and anything else ambiguous.
    if (!/^-?(\d+|\d{1,3}(,\d{2,3})*,\d{3})(\.\d+)?$/.test(s)) return null;
    return Number(s.replace(/,/g, ''));
}

function parseCell(field, raw) {
    if (isBlank(raw)) return field.required ? { error: `${field.label} is empty` } : { value: null };
    if (field.type === 'choice') {
        const value = field.choices[normal(raw)];
        return value ? { value } : { error: `${field.label} "${raw}" is not known. Use ${[...new Set(Object.values(field.choices))].join(' or ')}` };
    }
    if (field.type === 'number') {
        const n = parseNumber(raw);
        if (n === null) return { error: `${field.label} "${raw}" is not a number` };
        const value = Number(n.toFixed(field.integer ? 0 : field.decimals ?? 2));
        if (field.integer && value !== n) return { error: `${field.label} must be a whole number` };
        if (field.positive ? value <= 0 : value < 0) return { error: `${field.label} must be ${field.positive ? 'more than 0' : '0 or more'}` };
        if (value > field.max) return { error: `${field.label} is too large` };
        return { value };
    }
    const value = String(raw).trim();
    return value.length > field.max ? { error: `${field.label} is longer than ${field.max} characters` } : { value };
}

function mapHeader(type, header) {
    const names = header.map(normal);
    const columns = new Map();
    for (const f of type.fields) {
        // The exact label wins over an alias, so "Rate" cannot steal a column named "Cost rate".
        const accepted = [normal(f.label), normal(f.key), ...(f.aliases || []).map(normal)];
        const hit = accepted.map((a) => names.indexOf(a)).find((i) => i >= 0 && ![...columns.values()].includes(i));
        if (hit !== undefined) columns.set(f.key, hit);
    }
    const missing = type.fields.filter((f) => f.required && !columns.has(f.key)).map((f) => f.label);
    const used = new Set(columns.values());
    const ignored = header.filter((h, i) => !isBlank(h) && !used.has(i)).map(String);
    return { columns, missing, ignored };
}

const KEY_FIELD = { rolls: 'roll_code', customers: 'shop_name', suppliers: 'supplier_name', yarn: 'lot_code' };
const EXISTING = {
    rolls: 'SELECT than_code AS k FROM thans WHERE organization_id = ?',
    customers: 'SELECT shop_name AS k FROM retailers WHERE organization_id = ? AND is_deleted = 0',
    // Deleted suppliers still hold their unique name.
    suppliers: 'SELECT supplier_name AS k FROM suppliers WHERE organization_id = ?',
    yarn: 'SELECT lot_code AS k FROM yarn_lots WHERE organization_id = ?',
};

async function validate(conn, orgId, code, header, rows) {
    const type = IMPORT_TYPES[code];
    const { columns, missing, ignored } = mapHeader(type, header);
    if (missing.length) {
        return { records: [], ignored, errors: [{ row: 1, message: `Missing column${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}` }] };
    }
    const taken = new Set((await conn.query(EXISTING[code], [orgId])).map((r) => normalKey(r.k)));
    const specs = code === 'yarn'
        ? new Map((await conn.query('SELECT yarn_spec_id, spec_code, unit FROM yarn_specs WHERE organization_id = ?', [orgId])).map((s) => [normalKey(s.spec_code), s]))
        : null;

    const records = [];
    const errors = [];
    const seen = new Map();
    rows.forEach((row, i) => {
        const line = i + 2; // spreadsheet row number, header is row 1
        if (!Array.isArray(row) || row.every(isBlank)) return;
        const rec = { line };
        for (const f of type.fields) {
            const { value, error } = parseCell(f, columns.has(f.key) ? row[columns.get(f.key)] : null);
            if (error) errors.push({ row: line, message: error });
            rec[f.key] = value ?? null;
        }
        const key = rec[KEY_FIELD[code]];
        if (key) {
            const label = type.fields.find((f) => f.key === KEY_FIELD[code]).label;
            const k = normalKey(key);
            if (seen.has(k)) errors.push({ row: line, message: `${label} "${key}" is also on row ${seen.get(k)}` });
            else if (taken.has(k)) errors.push({ row: line, message: `${label} "${key}" already exists` });
            seen.set(k, line);
        }
        if (code === 'rolls' && rec.length && rec.unit && lengthToMeters(rec.length, rec.unit) <= 0) {
            errors.push({ row: line, message: 'Length is too small' });
        }
        if (specs && rec.spec_code && rec.unit) {
            const known = specs.get(normalKey(rec.spec_code));
            if (known && known.unit !== rec.unit) {
                errors.push({ row: line, message: `Yarn code "${rec.spec_code}" is measured in ${known.unit}, not ${rec.unit}` });
            } else if (!known) {
                specs.set(normalKey(rec.spec_code), { spec_code: rec.spec_code, unit: rec.unit });
            }
        }
        records.push(rec);
    });
    if (records.length === 0 && errors.length === 0) errors.push({ row: 2, message: 'The file has no rows' });
    return { records, errors, ignored, specs };
}

const normalKey = (v) => String(v).trim().toLowerCase();

const WRITERS = {
    async rolls(conn, orgId, records) {
        for (const r of records) {
            const meters = lengthToMeters(r.length, r.unit);
            const ins = await conn.query(
                `INSERT INTO thans
                    (organization_id, than_code, fabric_type, color, design, gsm, shade_lot, width_inches, is_remnant,
                     meter_length, remaining_stock, cost_per_meter, selling_price, warehouse_location, status, stock_source)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'available', 'opening_stock')`,
                [orgId, r.roll_code, r.fabric, r.color, r.design, r.gsm === null ? null : Math.round(r.gsm), r.shade_lot, r.width,
                    meters < 3 ? 1 : 0, meters, meters, rateToPerMeter(r.cost, r.unit), rateToPerMeter(r.price, r.unit), r.location]
            );
            await conn.query(
                `INSERT INTO inventory_movements
                    (organization_id, than_id, movement_type, quantity, to_location, reference_type, notes)
                 VALUES (?, ?, 'stock_in', ?, ?, 'opening_stock', 'Opening stock import')`,
                [orgId, Number(ins.insertId), meters, r.location]
            );
        }
    },
    async customers(conn, orgId, records, actor) {
        for (const r of records) {
            await conn.query(
                `INSERT INTO retailers
                    (organization_id, shop_name, contact_person, phone, market_location, gst_vat_number,
                     credit_limit, credit_days, outstanding_balance, assigned_user_id)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [orgId, r.shop_name, r.contact, r.phone, r.city, r.gst, r.credit_limit, r.credit_days ?? 30, r.balance ?? 0, actor.user_id || null]
            );
        }
    },
    async suppliers(conn, orgId, records) {
        for (const r of records) {
            await conn.query(
                'INSERT INTO suppliers (organization_id, supplier_name, factory_name, product_specialization) VALUES (?, ?, ?, ?)',
                [orgId, r.supplier_name, r.factory, r.specialization]
            );
        }
    },
    async yarn(conn, orgId, records, actor, specs) {
        for (const r of records) {
            const spec = specs.get(normalKey(r.spec_code));
            if (!spec.yarn_spec_id) {
                const ins = await conn.query(
                    'INSERT INTO yarn_specs (organization_id, spec_code, yarn_name, yarn_count, unit) VALUES (?, ?, ?, ?, ?)',
                    [orgId, r.spec_code.toUpperCase(), r.yarn_name, r.count, r.unit]
                );
                spec.yarn_spec_id = Number(ins.insertId);
            }
            const lot = await conn.query(
                `INSERT INTO yarn_lots
                    (organization_id, yarn_spec_id, lot_code, receipt_date, received_qty, available_qty, unit, unit_cost, warehouse_location)
                 VALUES (?, ?, ?, CURDATE(), ?, ?, ?, ?, ?)`,
                [orgId, spec.yarn_spec_id, r.lot_code.toUpperCase(), r.qty, r.qty, r.unit, r.cost, r.location]
            );
            await conn.query(
                `INSERT INTO yarn_movements
                    (organization_id, yarn_lot_id, movement_type, quantity, unit, unit_cost, destination_location, reason, actor_user_id, actor_username)
                 VALUES (?, ?, 'receipt', ?, ?, ?, ?, 'Opening stock import', ?, ?)`,
                [orgId, Number(lot.insertId), r.qty, r.unit, r.cost, r.location, actor.user_id || null, actor.username || 'system']
            );
        }
    },
};

function summarise(code, records) {
    const total = (fn) => Number(records.reduce((s, r) => s + fn(r), 0).toFixed(2));
    if (code === 'rolls') {
        return {
            'Total metres': total((r) => lengthToMeters(r.length, r.unit)),
            'Stock value at cost': total((r) => r.length * r.cost),
        };
    }
    if (code === 'customers') return { 'Total they owe': total((r) => r.balance || 0) };
    if (code === 'yarn') {
        return Object.fromEntries([...new Set(records.map((r) => r.unit))].map((u) => [`Total ${u}`, total((r) => (r.unit === u ? r.qty : 0))]));
    }
    return {};
}

/** Checks the file and, when `commit` is true and there are no errors, saves it. */
export async function runImport(pool, orgId, payload, actor = {}) {
    const { type: code, header, rows, commit = false } = payload;
    if (!Object.hasOwn(IMPORT_TYPES, String(code))) throw new DomainError('Choose what you are importing', 400);
    if (!Array.isArray(header) || !Array.isArray(rows)) throw new DomainError('header and rows are required', 400);
    if (rows.length > MAX_ROWS) throw new DomainError(`Import at most ${MAX_ROWS} rows at a time; this file has ${rows.length}`, 400, 'TOO_MANY_ROWS');

    const result = await withTransaction(pool, async (conn) => {
        // One import per organization at a time, so two tabs cannot both pass the duplicate check.
        await conn.query('SELECT organization_id FROM organizations WHERE organization_id = ? FOR UPDATE', [orgId]);
        const { records, errors, ignored, specs } = await validate(conn, orgId, code, header, rows);
        const out = {
            row_count: records.length, error_count: errors.length, errors: errors.slice(0, 100),
            ignored_columns: ignored, totals: errors.length ? {} : summarise(code, records), committed: false,
        };
        if (!commit || errors.length) return out;

        await WRITERS[code](conn, orgId, records, actor, specs);
        const batch = await conn.query(
            'INSERT INTO import_batches (organization_id, import_type, file_name, row_count, imported_by) VALUES (?, ?, ?, ?, ?)',
            [orgId, code, payload.file_name ? String(payload.file_name).slice(0, 200) : null, records.length, actor.username || null]
        );
        await recordAudit(conn, {
            orgId, userId: actor.user_id, username: actor.username, ipAddress: actor.ipAddress,
            action: `setup.import.${code}`, resourceType: 'import_batch', resourceId: Number(batch.insertId),
            details: { rows: records.length, totals: out.totals },
        });
        // Roll codes let the browser print QR labels for the new stock straight away.
        return { ...out, committed: true, roll_codes: code === 'rolls' ? records.map((r) => r.roll_code) : [] };
    });
    if (result.committed) invalidatePortalCaches(orgId);
    return result;
}

export const listImports = (pool, orgId) =>
    pool.query('SELECT * FROM import_batches WHERE organization_id = ? ORDER BY batch_id DESC LIMIT 20', [orgId]);
