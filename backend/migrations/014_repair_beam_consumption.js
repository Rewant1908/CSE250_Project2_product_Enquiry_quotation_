// 014_repair_beam_consumption.js — rebuild weaving_beams.warp_qty_consumed from the yarn ledger
//
// issueYarn()/returnYarn() used to read the beam without warp_qty_consumed, so each posting
// overwrote the running total instead of adding to it. yarn_movements was always correct, so
// it is the source of truth here. Beams without any ledger rows are left untouched.

export async function up(conn, { log = console.log } = {}) {
    const res = await conn.query(`
        UPDATE weaving_beams wb
        JOIN (
            SELECT organization_id, beam_id,
                   GREATEST(0, SUM(CASE movement_type WHEN 'issue' THEN quantity WHEN 'return' THEN -quantity ELSE 0 END)) AS net_qty
            FROM yarn_movements
            WHERE beam_id IS NOT NULL
            GROUP BY organization_id, beam_id
        ) led ON led.beam_id = wb.beam_id AND led.organization_id = wb.organization_id
        SET wb.warp_qty_consumed = led.net_qty
        WHERE wb.warp_qty_consumed <> led.net_qty
    `)
    log(`[migrate] 014_repair_beam_consumption: corrected ${Number(res.affectedRows || 0)} beam(s)`)
}
