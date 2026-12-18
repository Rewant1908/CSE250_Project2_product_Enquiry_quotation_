// backend/agents/tools/inventoryTools.js
// Real DB schema for thans (verified from memoryManager + operations route):
//   TABLE: thans
//     than_id, product_id, fabric_type, color, design,
//     cost_per_meter, selling_price, remaining_stock,
//     movement_speed, status, warehouse_location, updated_at
//   STATUS values: 'active' | 'sold' (NOT 'sold_out', NOT 'cancelled')
//   MOVEMENT_SPEED values: 'new' | 'fast' | 'slow' | 'dead'
//
//   TABLE: inventory_movements
//     movement_id, than_id, movement_type, quantity, notes, movement_date
//
// NULL SAFETY: All optional params use anyOf:[type, null].

import { getOrgId } from '../../tenantContext.js'

export const inventoryTools = [
  {
    name: 'get_low_stock_items',
    description:
      'Returns all thans (bales) whose remaining_stock is below the given threshold. ' +
      'Use when the user asks what is running low, what needs restocking, or what to reorder.',
    parameters: {
      type: 'object',
      properties: {
        threshold: {
          anyOf: [{ type: 'number' }, { type: 'null' }],
          description: 'Min remaining_stock to flag. Default 10.'
        }
      },
      required: [],
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const threshold = (args.threshold != null) ? args.threshold : 10
      const rows = await db.query(
        `SELECT t.than_id, t.fabric_type, t.color, t.design,
                t.remaining_stock, t.status, t.movement_speed,
                p.product_name, p.category,
                t.cost_per_meter, t.selling_price
         FROM   thans t
         LEFT JOIN products p ON p.product_id = t.product_id AND p.organization_id = t.organization_id
         WHERE  t.remaining_stock < ? AND t.status = 'available' AND t.organization_id = ?
         ORDER  BY t.remaining_stock ASC
         LIMIT  50`,
        [threshold, orgId]
      )
      return { low_stock_items: rows, threshold, count: rows.length }
    },
  },

  {
    name: 'get_dead_stock_items',
    description:
      'Returns thans classified as dead stock (movement_speed = dead) OR slow moving stock (movement_speed = slow). ' +
      'Use when the user asks about slow-moving inventory, dead stock, liquidation candidates, or aging stock.',
    parameters: {
      type: 'object',
      properties: {
        movement_speed: {
          anyOf: [
            { type: 'string', enum: ['dead', 'slow', 'both'] },
            { type: 'null' }
          ],
          description: 'Filter by movement speed: dead, slow, or both. Default is both.'
        }
      },
      required: []
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const speed = args.movement_speed || 'both'
      let speedCondition = `t.movement_speed IN ('dead', 'slow')`
      if (speed === 'dead') speedCondition = `t.movement_speed = 'dead'`
      if (speed === 'slow') speedCondition = `t.movement_speed = 'slow'`

      const rows = await db.query(
        `SELECT t.than_id, t.fabric_type, t.color, t.design,
                t.remaining_stock, t.movement_speed, t.status,
                p.product_name, p.category,
                t.cost_per_meter, t.selling_price,
                DATEDIFF(NOW(), t.updated_at) AS days_idle
         FROM   thans t
         LEFT JOIN products p ON p.product_id = t.product_id AND p.organization_id = t.organization_id
         WHERE  ${speedCondition}
           AND  t.remaining_stock > 0
           AND  t.status = 'available'
           AND  t.organization_id = ?
         ORDER  BY
           CASE t.movement_speed WHEN 'dead' THEN 0 ELSE 1 END,
           days_idle DESC
         LIMIT  50`,
        [orgId]
      )
      return { dead_stock_items: rows, count: rows.length, filter: speed }
    },
  },

  {
    name: 'get_stock_summary_by_category',
    description:
      'Returns total remaining stock and bale count grouped by product category. ' +
      'Use for a high-level inventory overview or when asked "what do we have in stock?"',
    parameters: { type: 'object', properties: {}, required: [] },
    execute: async (_args, db) => {
      const orgId = getOrgId(1)
      const rows = await db.query(
        `SELECT COALESCE(p.category, 'Grey / Unlinked') AS category,
                COUNT(t.than_id)              AS bale_count,
                SUM(t.remaining_stock)        AS total_stock,
                ROUND(AVG(t.selling_price), 2) AS avg_selling_price,
                ROUND(AVG(t.cost_per_meter), 2) AS avg_cost_price
         FROM   thans t
         LEFT JOIN products p ON p.product_id = t.product_id AND p.organization_id = t.organization_id
         WHERE  t.status = 'available' AND t.organization_id = ?
         GROUP  BY COALESCE(p.category, 'Grey / Unlinked')
         ORDER  BY total_stock DESC`,
        [orgId]
      )
      return { category_summary: rows }
    },
  },

  {
    name: 'search_product_stock',
    description:
      'Search for a specific product by name, fabric type, color or category and return current stock details. ' +
      'Use when the user asks about a particular fabric, colour, or product.',
    parameters: {
      type: 'object',
      properties: {
        search_term: { type: 'string', description: 'Product name, category, fabric type, color, or partial name.' }
      },
      required: ['search_term'],
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const term = `%${args.search_term}%`
      const rows = await db.query(
        `SELECT t.than_id, t.than_code, t.fabric_type, t.color, t.design,
                t.shade_lot, t.width_inches, t.shrinkage_pct, t.is_remnant,
                t.warehouse_location, t.remaining_stock, t.status, t.movement_speed,
                p.product_name, p.category,
                t.cost_per_meter, t.selling_price,
                t.updated_at
         FROM   thans t
         LEFT JOIN products p ON p.product_id = t.product_id AND p.organization_id = t.organization_id
         WHERE  (COALESCE(p.product_name, '') LIKE ? OR COALESCE(p.category, '') LIKE ?
              OR t.fabric_type LIKE ? OR COALESCE(t.color, '') LIKE ? OR COALESCE(t.design, '') LIKE ?
              OR t.than_code LIKE ? OR COALESCE(t.shade_lot, '') LIKE ?)
           AND  t.status = 'available'
           AND  t.remaining_stock > 0
           AND  t.organization_id = ?
         ORDER  BY t.remaining_stock DESC
         LIMIT  30`,
        [term, term, term, term, term, term, term, orgId]
      )
      return { results: rows, search_term: args.search_term, count: rows.length }
    },
  },

  {
    name: 'get_inventory_movement_history',
    description:
      'Returns recent inventory movements (IN / OUT / ADJUSTMENT) for a specific than or all thans. ' +
      'Use when tracing what happened to stock, or when debugging discrepancies.',
    parameters: {
      type: 'object',
      properties: {
        than_id: {
          anyOf: [{ type: 'number' }, { type: 'null' }],
          description: 'Optional than ID to filter movements for a single bale. Pass null for all.'
        },
        limit: {
          anyOf: [{ type: 'number' }, { type: 'null' }],
          description: 'Max records to return. Default 20.'
        }
      },
      required: [],
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const limit = (args.limit != null) ? args.limit : 20
      if (args.than_id != null) {
        const rows = await db.query(
          `SELECT im.movement_id, im.movement_type, im.quantity, im.movement_date,
                  im.notes, t.fabric_type, t.color, p.product_name
           FROM   inventory_movements im
           JOIN   thans t    ON t.than_id    = im.than_id AND t.organization_id = im.organization_id
           LEFT JOIN products p ON p.product_id = t.product_id AND p.organization_id = t.organization_id
           WHERE  im.than_id = ? AND im.organization_id = ?
           ORDER  BY im.movement_date DESC
           LIMIT  ?`,
          [args.than_id, orgId, limit]
        )
        return { movements: rows, than_id: args.than_id }
      }
      const rows = await db.query(
        `SELECT im.movement_id, im.movement_type, im.quantity, im.movement_date,
                im.notes, t.fabric_type, t.color, p.product_name, p.category
         FROM   inventory_movements im
         JOIN   thans t    ON t.than_id    = im.than_id AND t.organization_id = im.organization_id
         LEFT JOIN products p ON p.product_id = t.product_id AND p.organization_id = t.organization_id
         WHERE  im.organization_id = ?
         ORDER  BY im.movement_date DESC
         LIMIT  ?`,
        [orgId, limit]
      )
      return { movements: rows, count: rows.length }
    },
  },

  {
    name: 'transfer_than_location',
    description: 'Move a fabric roll (than) to a different warehouse rack/location and record an inventory transfer log.',
    parameters: {
      type: 'object',
      properties: {
        than_id:     { type: 'number', description: 'Than ID to transfer.' },
        to_location: { type: 'string', description: 'New warehouse rack or shelf location (e.g. Rack-B3).' },
        notes:       { anyOf: [{ type: 'string' }, { type: 'null' }] }
      },
      required: ['than_id', 'to_location']
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const [than] = await db.query(
        `SELECT than_id, than_code, warehouse_location, remaining_stock
         FROM thans WHERE than_id = ? AND organization_id = ?`,
        [args.than_id, orgId]
      )
      if (!than) return { error: `Than #${args.than_id} not found` }
      const fromLoc = than.warehouse_location || null
      const toLoc = args.to_location.trim()
      await db.query(
        `UPDATE thans SET warehouse_location = ?, updated_at = NOW() WHERE than_id = ? AND organization_id = ?`,
        [toLoc, args.than_id, orgId]
      )
      const qty = Number(than.remaining_stock) > 0 ? Number(than.remaining_stock) : 1
      await db.query(
        `INSERT INTO inventory_movements
            (organization_id, than_id, movement_type, quantity, from_location, to_location, reference_type, reference_id, notes, movement_date)
         VALUES (?, ?, 'transfer', ?, ?, ?, 'rack_transfer', ?, ?, NOW())`,
        [orgId, args.than_id, qty, fromLoc, toLoc, args.than_id, args.notes || `Transferred ${fromLoc || 'unassigned'} -> ${toLoc}`]
      )
      return { success: true, than_id: args.than_id, than_code: than.than_code, from_location: fromLoc, to_location: toLoc }
    }
  },

  {
    name: 'apply_clearance_markdown',
    description: 'Apply a liquidation discount percentage to dead/slow-moving thans and flag them for clearance.',
    parameters: {
      type: 'object',
      properties: {
        than_ids:     { type: 'array', items: { type: 'number' }, description: 'Array of than IDs to mark down.' },
        discount_pct: { type: 'number', description: 'Discount percentage (e.g. 15 for 15% off).' }
      },
      required: ['than_ids', 'discount_pct']
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      let updated = 0
      for (const thanId of (args.than_ids || [])) {
        const [than] = await db.query(
          `SELECT than_id, selling_price, original_selling_price FROM thans WHERE than_id = ? AND organization_id = ?`,
          [thanId, orgId]
        )
        if (!than) continue
        const orig = Number(than.original_selling_price ?? than.selling_price)
        const nextPrice = Math.max(0.01, Math.round(orig * (1 - Number(args.discount_pct) / 100) * 100) / 100)
        await db.query(
          `UPDATE thans SET original_selling_price = ?, selling_price = ?, is_clearance = 1, updated_at = NOW()
           WHERE than_id = ? AND organization_id = ?`,
          [orig, nextPrice, thanId, orgId]
        )
        updated++
      }
      return { success: true, updated, discount_pct: args.discount_pct }
    }
  },

  {
    name: 'search_thans_by_shade_or_width',
    description: 'Search fabric rolls (thans) by shade_lot, width_inches, finish_type, warehouse_location, remnant status, clearance status, fabric_type, or color.',
    parameters: {
      type: 'object',
      properties: {
        shade_lot:          { anyOf: [{ type: 'string' }, { type: 'null' }] },
        width_inches:       { anyOf: [{ type: 'number' }, { type: 'null' }] },
        finish_type:        { anyOf: [{ type: 'string' }, { type: 'null' }] },
        warehouse_location: { anyOf: [{ type: 'string' }, { type: 'null' }] },
        fabric_type:        { anyOf: [{ type: 'string' }, { type: 'null' }] },
        color:              { anyOf: [{ type: 'string' }, { type: 'null' }] },
        is_remnant:         { anyOf: [{ type: 'boolean' }, { type: 'null' }] },
        is_clearance:       { anyOf: [{ type: 'boolean' }, { type: 'null' }] },
        limit:              { anyOf: [{ type: 'number' }, { type: 'null' }] }
      },
      required: []
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const clauses = ['t.organization_id = ?', 't.remaining_stock > 0']
      const params = [orgId]
      if (args.shade_lot)          { clauses.push('t.shade_lot LIKE ?');          params.push(`%${args.shade_lot.trim()}%`) }
      if (args.width_inches != null) { clauses.push('t.width_inches = ?');        params.push(Number(args.width_inches)) }
      if (args.finish_type)        { clauses.push('t.finish_type LIKE ?');        params.push(`%${args.finish_type.trim()}%`) }
      if (args.warehouse_location) { clauses.push('t.warehouse_location LIKE ?'); params.push(`%${args.warehouse_location.trim()}%`) }
      if (args.fabric_type)        { clauses.push('t.fabric_type LIKE ?');        params.push(`%${args.fabric_type.trim()}%`) }
      if (args.color)              { clauses.push('t.color LIKE ?');              params.push(`%${args.color.trim()}%`) }
      if (args.is_remnant === true)  clauses.push('t.is_remnant = 1')
      if (args.is_clearance === true) clauses.push('t.is_clearance = 1')
      const limit = Math.max(1, Math.min(50, Number(args.limit ?? 25)))
      params.push(limit)
      const rows = await db.query(
        `SELECT t.than_id, t.than_code, p.product_name, p.category, t.fabric_type, t.color, t.design,
                t.shade_lot, t.width_inches, t.gsm, t.shrinkage_pct, t.finish_type,
                t.remaining_stock, t.selling_price, t.original_selling_price,
                t.is_remnant, t.is_clearance, t.warehouse_location, t.movement_speed
         FROM thans t
         LEFT JOIN products p ON p.product_id = t.product_id AND p.organization_id = t.organization_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY t.remaining_stock DESC
         LIMIT ?`,
        params
      )
      return { thans: rows, count: rows.length }
    }
  },

  {
    name: 'adjust_than_stock',
    description: 'Adjust a roll (than) stock for shrinkage, damage, audit, or cut-piece remnant flagging, and record an inventory_movements log.',
    parameters: {
      type: 'object',
      properties: {
        than_id:         { type: 'number', description: 'Than ID to adjust.' },
        adjustment_type: { anyOf: [{ type: 'string', enum: ['adjustment', 'damage', 'return'] }, { type: 'null' }] },
        deduct_meters:   { anyOf: [{ type: 'number' }, { type: 'null' }], description: 'Meters to deduct (e.g. shrinkage/damage loss).' },
        new_stock:       { anyOf: [{ type: 'number' }, { type: 'null' }], description: 'Exact stock after audit (if deduct_meters not used).' },
        mark_remnant:    { anyOf: [{ type: 'boolean' }, { type: 'null' }] },
        notes:           { anyOf: [{ type: 'string' }, { type: 'null' }] }
      },
      required: ['than_id']
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const validTypes = ['adjustment', 'damage', 'return']
      const dbMoveType = validTypes.includes(args.adjustment_type) ? args.adjustment_type : 'adjustment'
      const conn = await db.getConnection()
      try {
        await conn.beginTransaction()
        const [than] = await conn.query(
          `SELECT than_id, than_code, remaining_stock, warehouse_location, status, is_remnant
           FROM thans WHERE than_id = ? AND organization_id = ? FOR UPDATE`,
          [args.than_id, orgId]
        )
        if (!than) { await conn.rollback(); return { error: `Than #${args.than_id} not found` } }

        const oldStock = Number(than.remaining_stock)
        let targetStock = oldStock
        if (args.deduct_meters != null) {
          targetStock = Math.max(0, Math.round((oldStock - Number(args.deduct_meters)) * 100) / 100)
        } else if (args.new_stock != null) {
          targetStock = Math.max(0, Math.round(Number(args.new_stock) * 100) / 100)
        }
        const delta = Math.round((targetStock - oldStock) * 100) / 100
        const nextRemnant = args.mark_remnant !== undefined && args.mark_remnant !== null
          ? (args.mark_remnant ? 1 : 0)
          : (targetStock > 0 && targetStock < 3 ? 1 : than.is_remnant)

        let nextStatus = than.status
        if (targetStock <= 0) nextStatus = dbMoveType === 'damage' ? 'damaged' : 'sold_out'
        else if (than.status === 'sold_out' || than.status === 'damaged') nextStatus = 'available'

        await conn.query(
          `UPDATE thans SET remaining_stock = ?, status = ?, is_remnant = ?, updated_at = NOW()
           WHERE than_id = ? AND organization_id = ?`,
          [targetStock, nextStatus, nextRemnant, args.than_id, orgId]
        )

        const loggedQty = Math.abs(delta) > 0 ? Math.abs(delta) : 0.01
        const signPrefix = delta > 0 ? `+${delta}m` : (delta < 0 ? `${delta}m` : '0m')
        await conn.query(
          `INSERT INTO inventory_movements
              (organization_id, than_id, movement_type, quantity, from_location, to_location,
               reference_type, reference_id, notes, movement_date)
           VALUES (?, ?, ?, ?, ?, NULL, 'stock_adjustment', ?, ?, current_timestamp())`,
          [
            orgId, args.than_id, dbMoveType, loggedQty, than.warehouse_location || null, args.than_id,
            `${dbMoveType} (${signPrefix}, old=${oldStock}m -> new=${targetStock}m)${args.notes?.trim() ? ': ' + args.notes.trim() : ''}`
          ]
        )
        await conn.commit()
        return {
          success: true,
          than_id: args.than_id,
          than_code: than.than_code,
          old_stock: oldStock,
          new_stock: targetStock,
          status: nextStatus,
          is_remnant: Boolean(nextRemnant),
        }
      } catch (err) {
        await conn.rollback()
        return { error: err.message }
      } finally {
        conn.release()
      }
    }
  }
]
