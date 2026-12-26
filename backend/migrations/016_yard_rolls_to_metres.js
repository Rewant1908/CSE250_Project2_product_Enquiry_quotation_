// 016_yard_rolls_to_metres.js — correct warehouse stock created from yard-based weaving orders
//
// Rolls woven in yards were copied into `thans` as if yards were metres, overstating length by
// about 9% and understating cost and price per metre. Only rolls whose stock length still equals
// the yard figure are touched, so the migration is safe to run again. Metres already sold are
// kept as recorded; the correction comes out of what remains. Past sale margins are not rewritten.

const M = 0.9144

export async function up(conn, { log = console.log } = {}) {
    const rolls = await conn.query(`
        SELECT t.than_id, t.organization_id, t.meter_length, t.remaining_stock, t.cost_per_meter, t.selling_price,
               t.status, t.warehouse_location, r.roll_id, r.roll_code, o.target_selling_price
        FROM weaving_grey_rolls r
        JOIN thans t ON t.than_id = r.than_id AND t.organization_id = r.organization_id
        JOIN weaving_production_orders o
          ON o.production_order_id = r.production_order_id AND o.organization_id = r.organization_id
        WHERE r.unit = 'yard' AND t.meter_length = ROUND(r.measured_length, 2)`)

    const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100
    for (const r of rolls) {
        const used = Number(r.meter_length) - Number(r.remaining_stock)
        const length = round2(Number(r.meter_length) * M)
        const remaining = Math.max(0, round2(length - used))
        const cost = Number(r.cost_per_meter)
        const price = Number(r.selling_price)
        // Leave a price alone if someone has already set it by hand.
        const priceIsDerived = price === Number(r.target_selling_price) || price === cost
        await conn.beginTransaction()
        try {
            await conn.query(
                `UPDATE thans SET meter_length = ?, remaining_stock = ?, cost_per_meter = ?, selling_price = ?, status = ?
                 WHERE than_id = ?`,
                [length, remaining, round2(cost / M), priceIsDerived ? round2(price / M) : price,
                    remaining === 0 && r.status === 'available' ? 'sold_out' : r.status, r.than_id])
            const delta = round2(Number(r.remaining_stock) - remaining)
            if (delta > 0) {
                await conn.query(
                    `INSERT INTO inventory_movements
                        (organization_id, than_id, movement_type, quantity, from_location, reference_type, reference_id, notes)
                     VALUES (?, ?, 'adjustment', ?, ?, 'unit_correction', ?, ?)`,
                    [r.organization_id, r.than_id, delta, r.warehouse_location, r.roll_id,
                        `Yards corrected to metres on roll ${r.roll_code}`])
            }
            await conn.commit()
        } catch (err) {
            await conn.rollback()
            throw err
        }
    }
    log(`[migrate] 016_yard_rolls_to_metres: corrected ${rolls.length} roll(s)`)
}
