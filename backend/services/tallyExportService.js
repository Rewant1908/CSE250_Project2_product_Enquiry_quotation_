// backend/services/tallyExportService.js
// TallyPrime XML: ledger masters, then sales, receipt and credit-note vouchers.
//
// Tally's sign rule: a debit line has ISDEEMEDPOSITIVE=Yes and a negative AMOUNT; a credit line has
// No and a positive AMOUNT; every voucher must add up to zero. Purchases are not exported because
// bales are recorded without their input tax, and a guessed figure would be worse than none.

import { WeavingError as DomainError } from './weaving/weavingCommon.js';

const SETTINGS = Object.freeze({
    company: '', sales: 'Sales', cash: 'Cash', bank: 'Bank', tax: 'Output VAT',
    tax_mode: 'single', cgst: 'Output CGST', sgst: 'Output SGST', igst: 'Output IGST', home_state: '',
});
const WALK_IN = 'Walk-in Customer';

export async function getTallySettings(db, orgId) {
    const rows = await db.query(
        `SELECT setting_key, setting_value FROM app_settings WHERE organization_id = ? AND setting_key LIKE 'tally:%'`,
        [orgId]
    );
    const saved = Object.fromEntries(rows.map((r) => [r.setting_key.slice(6), r.setting_value]));
    return { ...SETTINGS, ...saved };
}

export async function saveTallySettings(pool, orgId, input) {
    const next = { ...(await getTallySettings(pool, orgId)) };
    for (const key of Object.keys(SETTINGS)) if (input[key] !== undefined) next[key] = String(input[key]).trim().slice(0, 100);
    if (!['single', 'gst'].includes(next.tax_mode)) throw new DomainError('tax_mode must be single or gst', 400);
    if (next.tax_mode === 'gst' && !/^\d{2}$/.test(next.home_state)) {
        throw new DomainError('Enter the first two digits of your GSTIN', 400);
    }
    for (const key of ['sales', 'cash', 'bank', ...(next.tax_mode === 'gst' ? ['cgst', 'sgst', 'igst'] : ['tax'])]) {
        if (!next[key]) throw new DomainError('Ledger names cannot be empty', 400);
    }
    for (const [key, value] of Object.entries(next)) {
        await pool.query(
            `INSERT INTO app_settings (organization_id, setting_key, setting_value) VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)`,
            [orgId, `tally:${key}`, value]
        );
    }
    return next;
}

const xml = (v) =>
    String(v ?? '')
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const paise = (v) => Math.round(Number(v) * 100);
const tallyDate = (d) => String(d).replace(/-/g, '');

function taxLines(cfg, tax, gstin) {
    const total = paise(tax);
    if (total === 0) return [];
    if (cfg.tax_mode === 'single') return [[cfg.tax, total]];
    const state = /^\d{2}/.exec(String(gstin || '').trim())?.[0];
    if (state && state !== cfg.home_state) return [[cfg.igst, total]];
    const half = Math.floor(total / 2);
    return [[cfg.cgst, half], [cfg.sgst, total - half]];
}

function voucher({ type, id, number, date, party, narration, lines }) {
    // lines: [ledger, paise, bill?]; positive = credit, negative = debit
    const sum = lines.reduce((s, l) => s + l[1], 0);
    if (sum !== 0) throw new DomainError(`${type} ${number} does not balance (off by ${(sum / 100).toFixed(2)})`, 409, 'VOUCHER_UNBALANCED');
    const entries = lines.filter((l) => l[1] !== 0).map(([ledger, amount, bill]) => `
      <ALLLEDGERENTRIES.LIST>
       <LEDGERNAME>${xml(ledger)}</LEDGERNAME>
       <ISDEEMEDPOSITIVE>${amount < 0 ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE>${ledger === party ? '\n       <ISPARTYLEDGER>Yes</ISPARTYLEDGER>' : ''}
       <AMOUNT>${(amount / 100).toFixed(2)}</AMOUNT>${bill ? `
       <BILLALLOCATIONS.LIST>
        <NAME>${xml(bill.name)}</NAME>
        <BILLTYPE>${bill.isNew ? 'New Ref' : 'Agst Ref'}</BILLTYPE>
        <AMOUNT>${(amount / 100).toFixed(2)}</AMOUNT>
       </BILLALLOCATIONS.LIST>` : ''}
      </ALLLEDGERENTRIES.LIST>`).join('');
    return `
    <TALLYMESSAGE xmlns:UDF="TallyUDF">
     <VOUCHER REMOTEID="${xml(id)}" VCHTYPE="${type}" ACTION="Create" OBJVIEW="Accounting Voucher View">
      <DATE>${tallyDate(date)}</DATE>
      <VOUCHERTYPENAME>${type}</VOUCHERTYPENAME>
      <VOUCHERNUMBER>${xml(number)}</VOUCHERNUMBER>
      <PARTYLEDGERNAME>${xml(party)}</PARTYLEDGERNAME>
      <PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>
      <ISINVOICE>No</ISINVOICE>
      <NARRATION>${xml(narration)}</NARRATION>${entries}
     </VOUCHER>
    </TALLYMESSAGE>`;
}

const ledger = (name, parent, extra = '') => `
    <TALLYMESSAGE xmlns:UDF="TallyUDF">
     <LEDGER NAME="${xml(name)}" ACTION="Create">
      <NAME.LIST><NAME>${xml(name)}</NAME></NAME.LIST>
      <PARENT>${xml(parent)}</PARENT>${extra}
     </LEDGER>
    </TALLYMESSAGE>`;

const envelope = (report, company, body) => `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
 <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
 <BODY>
  <IMPORTDATA>
   <REQUESTDESC>
    <REPORTNAME>${report}</REPORTNAME>${company ? `
    <STATICVARIABLES><SVCURRENTCOMPANY>${xml(company)}</SVCURRENTCOMPANY></STATICVARIABLES>` : ''}
   </REQUESTDESC>
   <REQUESTDATA>${body}
   </REQUESTDATA>
  </IMPORTDATA>
 </BODY>
</ENVELOPE>
`;

async function loadPeriod(pool, orgId, from, to) {
    for (const d of [from, to]) if (!/^\d{4}-\d{2}-\d{2}$/.test(String(d || ''))) throw new DomainError('Choose a from and to date', 400);
    if (from > to) throw new DomainError('The from date is after the to date', 400);
    const party = 'COALESCE(r.shop_name, c.customer_name)';
    const [sales, receipts, credits] = await Promise.all([
        pool.query(
            `SELECT i.invoice_id AS id, i.invoice_number AS number, DATE_FORMAT(i.invoice_date, '%Y-%m-%d') AS date,
                    i.subtotal_amount, i.tax_amount, i.total_amount, ${party} AS party, r.gst_vat_number AS gstin
             FROM invoices i
             LEFT JOIN retailers r ON r.retailer_id = i.retailer_id AND r.organization_id = i.organization_id
             LEFT JOIN customers c ON c.customer_id = i.customer_id AND c.organization_id = i.organization_id
             WHERE i.organization_id = ? AND i.invoice_date BETWEEN ? AND ? ORDER BY i.invoice_date, i.invoice_id`,
            [orgId, from, to]),
        pool.query(
            `SELECT p.payment_id AS id, DATE_FORMAT(p.payment_date, '%Y-%m-%d') AS date, p.amount_paid, p.mode, p.reference_number,
                    i.invoice_number, ${party} AS party, r.gst_vat_number AS gstin
             FROM payments p
             JOIN invoices i ON i.invoice_id = p.invoice_id AND i.organization_id = p.organization_id
             LEFT JOIN retailers r ON r.retailer_id = i.retailer_id AND r.organization_id = i.organization_id
             LEFT JOIN customers c ON c.customer_id = i.customer_id AND c.organization_id = i.organization_id
             WHERE p.organization_id = ? AND p.payment_date BETWEEN ? AND ? ORDER BY p.payment_date, p.payment_id`,
            [orgId, from, to]),
        pool.query(
            `SELECT n.credit_note_id AS id, n.credit_note_number AS number, DATE_FORMAT(n.credit_date, '%Y-%m-%d') AS date,
                    n.subtotal_amount, n.tax_amount, n.total_amount, n.reason, i.invoice_number, ${party} AS party, r.gst_vat_number AS gstin
             FROM credit_notes n
             LEFT JOIN invoices i ON i.invoice_id = n.invoice_id AND i.organization_id = n.organization_id
             LEFT JOIN retailers r ON r.retailer_id = n.retailer_id AND r.organization_id = n.organization_id
             LEFT JOIN customers c ON c.customer_id = n.customer_id AND c.organization_id = n.organization_id
             WHERE n.organization_id = ? AND n.status <> 'cancelled' AND n.credit_date BETWEEN ? AND ?
             ORDER BY n.credit_date, n.credit_note_id`,
            [orgId, from, to]),
    ]);
    return { sales, receipts, credits };
}

export async function previewTally(pool, orgId, { from, to }) {
    const cfg = await getTallySettings(pool, orgId);
    const { sales, receipts, credits } = await loadPeriod(pool, orgId, from, to);
    const total = (rows, key) => rows.reduce((s, r) => s + paise(r[key]), 0) / 100;
    const warnings = [];
    const mixed = receipts.filter((p) => p.mode === 'mixed').length;
    if (mixed) warnings.push(`${mixed} receipt(s) were paid by mixed modes and will go to "${cfg.bank}"`);
    if (cfg.tax_mode === 'gst') {
        const noGstin = new Set(sales.filter((s) => !/^\d{2}/.test(String(s.gstin || '').trim())).map((s) => s.party || WALK_IN));
        if (noGstin.size) warnings.push(`${noGstin.size} customer(s) have no GSTIN and will be treated as same-state (CGST + SGST)`);
    }
    const [{ n }] = await pool.query(
        `SELECT COUNT(*) AS n FROM (SELECT 1 FROM retailers WHERE organization_id = ? AND is_deleted = 0 GROUP BY shop_name HAVING COUNT(*) > 1) d`, [orgId]);
    if (Number(n)) warnings.push(`${n} customer name(s) are used more than once and will share one Tally ledger`);
    return {
        sales: { count: sales.length, amount: total(sales, 'total_amount') },
        receipts: { count: receipts.length, amount: total(receipts, 'amount_paid') },
        credit_notes: { count: credits.length, amount: total(credits, 'total_amount') },
        warnings,
    };
}

export async function exportLedgers(pool, orgId, range) {
    const cfg = await getTallySettings(pool, orgId);
    const { sales, receipts, credits } = await loadPeriod(pool, orgId, range.from, range.to);
    const parties = new Map();
    for (const r of [...sales, ...receipts, ...credits]) parties.set(r.party || WALK_IN, r.gstin);
    const taxes = cfg.tax_mode === 'gst' ? [cfg.cgst, cfg.sgst, cfg.igst] : [cfg.tax];
    const body = [
        ledger(cfg.sales, 'Sales Accounts'),
        ...taxes.map((t) => ledger(t, 'Duties & Taxes')),
        ...(cfg.cash === 'Cash' ? [] : [ledger(cfg.cash, 'Cash-in-Hand')]), // "Cash" is built in to Tally
        ledger(cfg.bank, 'Bank Accounts'),
        ...[...parties].map(([name, gstin]) => ledger(name, 'Sundry Debtors', `
      <ISBILLWISEON>Yes</ISBILLWISEON>${gstin && cfg.tax_mode === 'gst' ? `\n      <PARTYGSTIN>${xml(gstin)}</PARTYGSTIN>` : ''}`)),
    ].join('');
    return envelope('All Masters', cfg.company, body);
}

export async function exportVouchers(pool, orgId, range) {
    const cfg = await getTallySettings(pool, orgId);
    const { sales, receipts, credits } = await loadPeriod(pool, orgId, range.from, range.to);
    const out = [];
    for (const s of sales) {
        const party = s.party || WALK_IN;
        out.push(voucher({
            type: 'Sales', id: `kterp-${orgId}-inv-${s.id}`, number: s.number, date: s.date, party, narration: `Invoice ${s.number}`,
            lines: [
                [party, -paise(s.total_amount), { name: s.number, isNew: true }],
                [cfg.sales, paise(s.subtotal_amount)],
                ...taxLines(cfg, s.tax_amount, s.gstin),
            ],
        }));
    }
    for (const p of receipts) {
        const party = p.party || WALK_IN;
        const amount = paise(p.amount_paid);
        out.push(voucher({
            type: 'Receipt', id: `kterp-${orgId}-pay-${p.id}`, number: `RCT-${p.id}`, date: p.date, party,
            narration: [`Against ${p.invoice_number}`, p.mode, p.reference_number].filter(Boolean).join(', '),
            lines: [[party, amount, { name: p.invoice_number }], [p.mode === 'cash' ? cfg.cash : cfg.bank, -amount]],
        }));
    }
    for (const n of credits) {
        const party = n.party || WALK_IN;
        out.push(voucher({
            type: 'Credit Note', id: `kterp-${orgId}-cn-${n.id}`, number: n.number, date: n.date, party, narration: n.reason,
            lines: [
                [party, paise(n.total_amount), n.invoice_number ? { name: n.invoice_number } : { name: n.number, isNew: true }],
                [cfg.sales, -paise(n.subtotal_amount)],
                ...taxLines(cfg, n.tax_amount, n.gstin).map(([l, a]) => [l, -a]),
            ],
        }));
    }
    if (out.length === 0) throw new DomainError('Nothing to export for these dates', 404, 'NOTHING_TO_EXPORT');
    return envelope('Vouchers', cfg.company, out.join(''));
}
