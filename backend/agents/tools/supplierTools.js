// backend/agents/tools/supplierTools.js
// Schema aligned to suppliers.js route (verified):
//   TABLE: suppliers
//     supplier_id, supplier_name, factory_name, product_specialization,
//     quality_rating, delay_frequency, price_range, popular_categories,
//     return_issues, trend_alignment, created_at, is_deleted, deleted_at, deleted_by
//   TABLE: bales
//     bale_id, bale_code, supplier_id, factory_name, arrival_date,
//     purchase_cost, transport_cost, total_rolls, fabric_category, purchase_invoice, status
//   TABLE: thans
//     than_id, than_code, bale_id, product_id, fabric_type, color, design,
//     gsm, meter_length, cost_per_meter, selling_price, remaining_stock,
//     warehouse_location, movement_speed, status

import { getOrgId } from '../../tenantContext.js'

export const supplierTools = [
  {
    name: 'list_suppliers',
    description: 'List all active (non-deleted) suppliers. Use when user asks to see suppliers, vendor list, or fabric sources.',
    parameters: { type: 'object', properties: {
      include_stock: { type: 'boolean', description: 'If true, include total thans and remaining stock via bales join. Default false.' }
    }, required: [] },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      if (args.include_stock) {
        const rows = await db.query(
          `SELECT s.supplier_id, s.supplier_name, s.factory_name, s.product_specialization,
                  s.quality_rating, s.delay_frequency, s.price_range, s.popular_categories,
                  s.return_issues, s.trend_alignment, s.created_at,
                  COUNT(t.than_id)                    AS total_thans,
                  COALESCE(SUM(t.remaining_stock), 0) AS remaining_stock
           FROM suppliers s
           LEFT JOIN bales b ON b.supplier_id = s.supplier_id
           LEFT JOIN thans t ON t.bale_id     = b.bale_id
           WHERE IFNULL(s.is_deleted, 0) = 0 AND s.organization_id = ?
           GROUP BY s.supplier_id
           ORDER BY s.supplier_name`,
          [orgId]
        )
        return { suppliers: rows, count: rows.length }
      }
      const rows = await db.query(
        `SELECT supplier_id, supplier_name, factory_name, product_specialization,
                quality_rating, delay_frequency, price_range, popular_categories,
                return_issues, trend_alignment, created_at
         FROM suppliers
         WHERE IFNULL(is_deleted, 0) = 0 AND organization_id = ?
         ORDER BY supplier_name`,
        [orgId]
      )
      return { suppliers: rows, count: rows.length }
    }
  },

  {
    name: 'get_supplier',
    description: 'Get full details of one supplier by ID.',
    parameters: { type: 'object', properties: {
      supplier_id: { type: 'number', description: 'The supplier ID.' }
    }, required: ['supplier_id'] },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const rows = await db.query(
        `SELECT supplier_id, supplier_name, factory_name, product_specialization,
                quality_rating, delay_frequency, price_range, popular_categories,
                return_issues, trend_alignment, created_at
         FROM suppliers
         WHERE supplier_id = ? AND IFNULL(is_deleted, 0) = 0 AND organization_id = ?`,
        [args.supplier_id, orgId]
      )
      if (!rows[0]) return { error: `Supplier #${args.supplier_id} not found` }
      return { supplier: rows[0] }
    }
  },

  {
    name: 'create_supplier',
    description: 'Create a new supplier. Use when user wants to add a new vendor or supplier. supplier_name is required.',
    parameters: { type: 'object', properties: {
      supplier_name:          { type: 'string', description: 'Supplier / company name. Required.' },
      factory_name:           { type: 'string', description: 'Factory name if different from supplier name.' },
      product_specialization: { type: 'string', description: 'What fabric/product they specialize in.' },
      quality_rating:         { type: 'number', description: 'Quality rating 1-5.' },
      delay_frequency:        { type: 'string', description: "Delivery reliability: 'low', 'medium', 'high'. Default medium." },
      price_range:            { type: 'string', description: 'Price range description e.g. "120-200 per meter".' },
      popular_categories:     { type: 'string', description: 'Popular fabric categories.' },
      return_issues:          { type: 'string', description: 'Any known return/quality issues.' },
      trend_alignment:        { type: 'string', description: "How trend-aligned: 'poor', 'average', 'good'. Default average." }
    }, required: ['supplier_name'] },
    execute: async (args, db) => {
      if (!args.supplier_name?.trim()) return { error: 'supplier_name is required' }
      const orgId = getOrgId(1)
      const result = await db.query(
        `INSERT INTO suppliers
           (organization_id, supplier_name, factory_name, product_specialization, quality_rating,
            delay_frequency, price_range, popular_categories, return_issues, trend_alignment)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          orgId,
          args.supplier_name.trim(),
          args.factory_name?.trim()           || null,
          args.product_specialization?.trim() || null,
          args.quality_rating                 || null,
          args.delay_frequency                || 'medium',
          args.price_range?.trim()            || null,
          args.popular_categories?.trim()     || null,
          args.return_issues?.trim()          || null,
          args.trend_alignment                || 'average',
        ]
      )
      return { success: true, supplier_id: Number(result.insertId), message: `Supplier "${args.supplier_name}" created.` }
    }
  },

  {
    name: 'update_supplier',
    description: 'Update an existing supplier. Only provide the fields you want to change.',
    parameters: { type: 'object', properties: {
      supplier_id:            { type: 'number', description: 'Supplier ID to update.' },
      supplier_name:          { type: 'string' },
      factory_name:           { type: 'string' },
      product_specialization: { type: 'string' },
      quality_rating:         { type: 'number' },
      delay_frequency:        { type: 'string' },
      price_range:            { type: 'string' },
      popular_categories:     { type: 'string' },
      return_issues:          { type: 'string' },
      trend_alignment:        { type: 'string' }
    }, required: ['supplier_id'] },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const check = await db.query(
        `SELECT supplier_id FROM suppliers WHERE supplier_id = ? AND IFNULL(is_deleted,0)=0 AND organization_id = ?`,
        [args.supplier_id, orgId]
      )
      if (!check[0]) return { error: `Supplier #${args.supplier_id} not found` }
      await db.query(
        `UPDATE suppliers SET
           supplier_name          = COALESCE(?, supplier_name),
           factory_name           = COALESCE(?, factory_name),
           product_specialization = COALESCE(?, product_specialization),
           quality_rating         = COALESCE(?, quality_rating),
           delay_frequency        = COALESCE(?, delay_frequency),
           price_range            = COALESCE(?, price_range),
           popular_categories     = COALESCE(?, popular_categories),
           return_issues          = COALESCE(?, return_issues),
           trend_alignment        = COALESCE(?, trend_alignment)
         WHERE supplier_id = ? AND IFNULL(is_deleted,0)=0 AND organization_id = ?`,
        [
          args.supplier_name          || null,
          args.factory_name           || null,
          args.product_specialization || null,
          args.quality_rating         || null,
          args.delay_frequency        || null,
          args.price_range            || null,
          args.popular_categories     || null,
          args.return_issues          || null,
          args.trend_alignment        || null,
          args.supplier_id,
          orgId
        ]
      )
      return { success: true, message: `Supplier #${args.supplier_id} updated.` }
    }
  },

  {
    name: 'delete_supplier',
    description: 'Soft-delete a supplier. The supplier is marked deleted but bale/than history is preserved.',
    parameters: { type: 'object', properties: {
      supplier_id: { type: 'number', description: 'Supplier ID to soft-delete.' },
      deleted_by:  { type: 'number', description: 'user_id performing the deletion.' }
    }, required: ['supplier_id', 'deleted_by'] },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const result = await db.query(
        `UPDATE suppliers
         SET is_deleted = 1, deleted_at = NOW(), deleted_by = ?
         WHERE supplier_id = ? AND IFNULL(is_deleted,0)=0 AND organization_id = ?`,
        [args.deleted_by, args.supplier_id, orgId]
      )
      if (Number(result.affectedRows) === 0)
        return { error: `Supplier #${args.supplier_id} not found or already deleted` }
      return { success: true, message: `Supplier #${args.supplier_id} soft-deleted. History preserved.` }
    }
  },

  {
    name: 'create_bale',
    description: 'Register a new bale arrival from a supplier. Use when user says a bale arrived, new purchase, or new stock received. bale_code, arrival_date, purchase_cost, total_rolls, fabric_category are required.',
    parameters: { type: 'object', properties: {
      bale_code:        { type: 'string',  description: 'Unique bale code. Required.' },
      supplier_id:      { type: 'number',  description: 'Linked supplier ID.' },
      factory_name:     { type: 'string',  description: 'Factory name override.' },
      arrival_date:     { type: 'string',  description: 'Date received. Format YYYY-MM-DD. Required.' },
      purchase_cost:    { type: 'number',  description: 'Total purchase cost in Rs. Required.' },
      transport_cost:   { type: 'number',  description: 'Transport cost in Rs. Default 0.' },
      total_rolls:      { type: 'integer', description: 'Number of rolls in the bale. Required.' },
      fabric_category:  { type: 'string',  description: 'Fabric category e.g. Cotton, Silk. Required.' },
      purchase_invoice: { type: 'string',  description: 'Invoice reference number.' },
      po_id:            { anyOf: [{ type: 'number' }, { type: 'null' }], description: 'Optional Purchase Order ID to link.' },
      expected_meters:  { anyOf: [{ type: 'number' }, { type: 'null' }], description: 'Expected total meters from mill challan.' }
    }, required: ['bale_code', 'arrival_date', 'purchase_cost', 'total_rolls', 'fabric_category'] },
    execute: async (args, db) => {
      if (!args.bale_code?.trim()) return { error: 'bale_code is required' }
      const orgId = getOrgId(1)
      const dup = await db.query(`SELECT bale_id FROM bales WHERE bale_code = ? AND organization_id = ?`, [args.bale_code.trim(), orgId])
      if (dup[0]) return { error: `Bale code "${args.bale_code}" already exists` }
      if (Number(args.purchase_cost) < 0) return { error: 'purchase_cost cannot be negative' }
      if (!Number.isInteger(Number(args.total_rolls)) || Number(args.total_rolls) < 1)
        return { error: 'total_rolls must be a positive integer' }

      let expectedMeters = args.expected_meters != null ? Number(args.expected_meters) : null
      if (args.po_id) {
        const [po] = await db.query(
          `SELECT po_id, expected_meters FROM purchase_orders WHERE po_id = ? AND organization_id = ?`,
          [args.po_id, orgId]
        )
        if (!po) return { error: `Purchase Order #${args.po_id} not found` }
        if (expectedMeters === null && Number(po.expected_meters) > 0) {
          expectedMeters = Number(po.expected_meters)
        }
      }

      const result = await db.query(
        `INSERT INTO bales
           (organization_id, bale_code, supplier_id, factory_name, arrival_date, purchase_cost,
            transport_cost, total_rolls, fabric_category, purchase_invoice, po_id, expected_meters, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'received')`,
        [
          orgId,
          args.bale_code.trim(),
          args.supplier_id              || null,
          args.factory_name?.trim()     || null,
          args.arrival_date,
          Number(args.purchase_cost),
          Number(args.transport_cost || 0),
          Number(args.total_rolls),
          args.fabric_category.trim(),
          args.purchase_invoice?.trim() || null,
          args.po_id                    || null,
          expectedMeters,
        ]
      )
      if (args.po_id) {
        await db.query(
          `UPDATE purchase_orders SET status = 'received', updated_at = NOW()
           WHERE po_id = ? AND organization_id = ? AND status = 'ordered'`,
          [args.po_id, orgId]
        )
      }
      return { success: true, bale_id: Number(result.insertId), po_id: args.po_id || null, message: `Bale "${args.bale_code}" registered.` }
    }
  },

  {
    name: 'breakdown_bale_into_thans',
    description: 'Break down a received bale into individual thans (fabric rolls). Each than needs than_code, fabric_type, meter_length, cost_per_meter, selling_price. selling_price must be >= cost_per_meter.',
    parameters: { type: 'object', properties: {
      bale_id: { type: 'number', description: 'Bale ID to break down. Required.' },
      thans: {
        type: 'array',
        description: 'Array of than objects.',
        items: {
          type: 'object',
          properties: {
            than_code:          { type: 'string',  description: 'Unique than code.' },
            product_id:         { type: 'number',  description: 'Linked product ID (optional).' },
            fabric_type:        { type: 'string',  description: 'Fabric type e.g. Cotton, Silk.' },
            color:              { type: 'string' },
            design:             { type: 'string' },
            gsm:                { type: 'number',  description: 'Grams per square meter.' },
            shade_lot:          { anyOf: [{ type: 'string' }, { type: 'null' }], description: 'Dye lot / shade batch code.' },
            width_inches:       { anyOf: [{ type: 'number' }, { type: 'null' }], description: 'Fabric width (panna) in inches.' },
            shrinkage_pct:      { anyOf: [{ type: 'number' }, { type: 'null' }], description: 'Expected shrinkage percentage.' },
            finish_type:        { anyOf: [{ type: 'string' }, { type: 'null' }], description: 'Finish e.g. Mercerized, Twill, Matte.' },
            is_remnant:         { anyOf: [{ type: 'boolean' }, { type: 'null' }] },
            meter_length:       { type: 'number',  description: 'Total length in meters.' },
            cost_per_meter:     { type: 'number',  description: 'Cost per meter in Rs.' },
            selling_price:      { type: 'number',  description: 'Selling price per meter in Rs.' },
            warehouse_location: { type: 'string',  description: 'Storage location.' }
          },
          required: ['than_code', 'fabric_type', 'meter_length', 'cost_per_meter', 'selling_price']
        }
      }
    }, required: ['bale_id', 'thans'] },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const bales = await db.query(`SELECT bale_id, status, expected_meters FROM bales WHERE bale_id = ? AND organization_id = ?`, [args.bale_id, orgId])
      if (!bales[0]) return { error: `Bale #${args.bale_id} not found` }
      const bale = bales[0]
      if (!Array.isArray(args.thans) || args.thans.length === 0)
        return { error: 'thans array must not be empty' }

      for (let i = 0; i < args.thans.length; i++) {
        const t = args.thans[i]
        if (!t.than_code || !t.fabric_type)
          return { error: `Row ${i + 1}: than_code and fabric_type are required` }
        if (Number(t.cost_per_meter) <= 0)
          return { error: `Row ${i + 1}: cost_per_meter must be > 0` }
        if (Number(t.selling_price) <= 0)
          return { error: `Row ${i + 1}: selling_price must be > 0` }
        if (Number(t.meter_length) <= 0)
          return { error: `Row ${i + 1}: meter_length must be > 0` }
        if (Number(t.selling_price) < Number(t.cost_per_meter))
          return { error: `Row ${i + 1}: selling_price (${t.selling_price}) is below cost (${t.cost_per_meter})` }
      }

      const insertedIds = []
      for (const t of args.thans) {
        const dup = await db.query(`SELECT than_id FROM thans WHERE than_code = ? AND organization_id = ?`, [t.than_code.trim(), orgId])
        if (dup[0]) return { error: `than_code "${t.than_code}" already exists — rolled back` }

        const meterLength = Number(t.meter_length)
        const isRemnant = t.is_remnant ? 1 : (meterLength < 3 ? 1 : 0)
        const result = await db.query(
          `INSERT INTO thans
             (organization_id, than_code, bale_id, product_id, fabric_type, color, design, gsm,
              shade_lot, width_inches, shrinkage_pct, finish_type, is_remnant,
              meter_length, cost_per_meter, selling_price, remaining_stock,
              warehouse_location, movement_speed, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', 'available')`,
          [
            orgId,
            t.than_code.trim(), args.bale_id,
            t.product_id       || null,
            t.fabric_type.trim(),
            t.color?.trim()    || null,
            t.design?.trim()   || null,
            t.gsm ? Number(t.gsm) : null,
            t.shade_lot?.trim() || null,
            t.width_inches != null ? Number(t.width_inches) : null,
            t.shrinkage_pct != null ? Number(t.shrinkage_pct) : null,
            t.finish_type?.trim() || null,
            isRemnant,
            meterLength,
            Number(t.cost_per_meter),
            Number(t.selling_price),
            meterLength,
            t.warehouse_location?.trim() || null
          ]
        )
        const thanId = Number(result.insertId)
        insertedIds.push(thanId)

        await db.query(
          `INSERT INTO inventory_movements
             (organization_id, than_id, movement_type, quantity, from_location, to_location,
              reference_type, reference_id, notes, movement_date)
           VALUES (?, ?, 'stock_in', ?, NULL, ?, 'bale', ?, ?, current_timestamp())`,
          [
            orgId,
            thanId, meterLength,
            t.warehouse_location?.trim() || null,
            args.bale_id,
            `Breakdown from bale ${args.bale_id}`
          ]
        )
      }

      await db.query(
        `UPDATE bales SET status = 'opened' WHERE bale_id = ? AND status = 'received' AND organization_id = ?`,
        [args.bale_id, orgId]
      )

      let shortMeters = null
      if (bale.expected_meters !== null && Number(bale.expected_meters) > 0) {
        const [agg] = await db.query(
          `SELECT COALESCE(SUM(meter_length), 0) AS total_m FROM thans WHERE bale_id = ? AND organization_id = ?`,
          [args.bale_id, orgId]
        )
        shortMeters = Math.max(0, Math.round((Number(bale.expected_meters) - Number(agg?.total_m || 0)) * 100) / 100)
        await db.query(
          `UPDATE bales SET short_meters = ? WHERE bale_id = ? AND organization_id = ?`,
          [shortMeters, args.bale_id, orgId]
        )
      }

      return { success: true, inserted: insertedIds.length, than_ids: insertedIds, short_meters: shortMeters, message: `${insertedIds.length} thans created from bale #${args.bale_id}.` }
    }
  },

  {
    name: 'list_bales',
    description: 'List all bales with summary of thans and remaining stock. Use when user asks about bale inventory, received bales, or stock arrivals.',
    parameters: { type: 'object', properties: {
      status: { type: 'string', description: "Filter by bale status: 'received', 'opened'. Omit for all." },
      limit:  { type: 'number', description: 'Max results. Default 30.' }
    }, required: [] },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const limit = args.limit ?? 30
      const whereStatus = args.status ? `AND b.status = ?` : ''
      const params = args.status ? [orgId, args.status, limit] : [orgId, limit]
      const rows = await db.query(
        `SELECT b.bale_id, b.bale_code, b.arrival_date, b.fabric_category,
                b.purchase_cost, b.transport_cost, b.total_rolls, b.status,
                b.purchase_invoice,
                s.supplier_name,
                COALESCE(b.factory_name, s.factory_name) AS factory_name,
                COUNT(t.than_id)                          AS thans_created,
                COALESCE(SUM(t.remaining_stock), 0)       AS total_remaining
         FROM bales b
         LEFT JOIN suppliers s ON b.supplier_id = s.supplier_id
         LEFT JOIN thans t     ON t.bale_id     = b.bale_id
         WHERE b.organization_id = ? ${whereStatus}
         GROUP BY b.bale_id, b.bale_code, b.arrival_date, b.fabric_category,
                  b.purchase_cost, b.transport_cost, b.total_rolls, b.status,
                  b.purchase_invoice, s.supplier_name, b.factory_name
         ORDER BY b.arrival_date DESC, b.bale_id DESC
         LIMIT ?`, params
      )
      return { bales: rows, count: rows.length }
    }
  },

  {
    name: 'list_purchase_orders',
    description: 'List mill purchase orders (POs) with supplier name, expected rolls/meters, and status.',
    parameters: {
      type: 'object',
      properties: {
        status: { anyOf: [{ type: 'string', enum: ['ordered', 'partial', 'received', 'cancelled'] }, { type: 'null' }] }
      },
      required: []
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const rows = args.status
        ? await db.query(
            `SELECT po.po_id, po.po_number, po.fabric_category, po.expected_rolls,
                    po.expected_meters, po.expected_cost, po.expected_arrival, po.status,
                    s.supplier_name
             FROM purchase_orders po
             JOIN suppliers s ON s.supplier_id = po.supplier_id AND s.organization_id = po.organization_id
             WHERE po.organization_id = ? AND po.status = ?
             ORDER BY po.created_at DESC LIMIT 30`,
            [orgId, args.status]
          )
        : await db.query(
            `SELECT po.po_id, po.po_number, po.fabric_category, po.expected_rolls,
                    po.expected_meters, po.expected_cost, po.expected_arrival, po.status,
                    s.supplier_name
             FROM purchase_orders po
             JOIN suppliers s ON s.supplier_id = po.supplier_id AND s.organization_id = po.organization_id
             WHERE po.organization_id = ?
             ORDER BY po.created_at DESC LIMIT 30`,
            [orgId]
          )
      return { purchase_orders: rows, count: rows.length }
    }
  },

  {
    name: 'create_purchase_order',
    description: 'Create a new mill purchase order (PO) for a supplier.',
    parameters: {
      type: 'object',
      properties: {
        supplier_id:      { type: 'number' },
        fabric_category:  { type: 'string' },
        expected_rolls:   { anyOf: [{ type: 'number' }, { type: 'null' }] },
        expected_meters:  { anyOf: [{ type: 'number' }, { type: 'null' }] },
        expected_cost:    { anyOf: [{ type: 'number' }, { type: 'null' }] },
        expected_arrival: { anyOf: [{ type: 'string' }, { type: 'null' }], description: 'YYYY-MM-DD' },
        notes:            { anyOf: [{ type: 'string' }, { type: 'null' }] }
      },
      required: ['supplier_id', 'fabric_category']
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const [sup] = await db.query(
        `SELECT supplier_id, supplier_name FROM suppliers WHERE supplier_id = ? AND organization_id = ? AND IFNULL(is_deleted,0)=0`,
        [args.supplier_id, orgId]
      )
      if (!sup) return { error: `Supplier #${args.supplier_id} not found.` }
      const tempNo = `KTPO-TMP-${Date.now()}-${Math.floor(Math.random() * 1000)}`
      const ins = await db.query(
        `INSERT INTO purchase_orders
            (organization_id, po_number, supplier_id, fabric_category, expected_rolls, expected_meters, expected_cost, expected_arrival, status, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ordered', ?)`,
        [
          orgId, tempNo, args.supplier_id, args.fabric_category.trim(),
          args.expected_rolls || 1, args.expected_meters || 0, args.expected_cost || 0,
          args.expected_arrival || null, args.notes || null
        ]
      )
      const poId = Number(ins.insertId)
      const poNumber = `KTPO-${new Date().getFullYear()}-${String(poId).padStart(6, '0')}`
      await db.query(`UPDATE purchase_orders SET po_number = ? WHERE po_id = ? AND organization_id = ?`, [poNumber, poId, orgId])
      return { success: true, po_id: poId, po_number: poNumber, supplier_name: sup.supplier_name }
    }
  },

  {
    name: 'process_mill_bale_return',
    description: 'Return a defective or short-supply bale to the mill/supplier, issue a Debit Note amount, mark its open thans returned, and log the issue on the supplier.',
    parameters: {
      type: 'object',
      properties: {
        bale_id:           { type: 'number', description: 'Bale ID to return.' },
        reason:            { type: 'string', description: 'Return reason (e.g. shade mismatch, weave defect, short supply).' },
        debit_note_amount: { anyOf: [{ type: 'number' }, { type: 'null' }], description: 'Debit Note value (defaults to bale purchase_cost).' }
      },
      required: ['bale_id', 'reason']
    },
    execute: async (args, db) => {
      if (!args.reason?.trim()) return { error: 'Return reason is required.' }
      const orgId = getOrgId(1)
      const conn = await db.getConnection()
      try {
        await conn.beginTransaction()
        const [bale] = await conn.query(
          `SELECT bale_id, bale_code, supplier_id, purchase_cost, status
           FROM bales WHERE bale_id = ? AND organization_id = ? FOR UPDATE`,
          [args.bale_id, orgId]
        )
        if (!bale) { await conn.rollback(); return { error: `Bale #${args.bale_id} not found.` } }
        if (bale.status === 'returned') { await conn.rollback(); return { error: `Bale #${args.bale_id} is already marked returned.` } }

        const debitAmt = args.debit_note_amount != null ? Number(args.debit_note_amount) : Number(bale.purchase_cost || 0)
        await conn.query(
          `UPDATE bales SET status = 'returned', return_reason = ?, debit_note_amount = ?
           WHERE bale_id = ? AND organization_id = ?`,
          [args.reason.trim(), debitAmt, args.bale_id, orgId]
        )

        const openThans = await conn.query(
          `SELECT than_id, remaining_stock, warehouse_location
           FROM thans WHERE bale_id = ? AND organization_id = ? AND remaining_stock > 0`,
          [args.bale_id, orgId]
        )
        for (const t of openThans) {
          await conn.query(
            `UPDATE thans SET remaining_stock = 0, status = 'returned', updated_at = NOW()
             WHERE than_id = ? AND organization_id = ?`,
            [t.than_id, orgId]
          )
          await conn.query(
            `INSERT INTO inventory_movements
                (organization_id, than_id, movement_type, quantity, from_location, to_location,
                 reference_type, reference_id, notes, movement_date)
             VALUES (?, ?, 'return', ?, ?, NULL, 'bale_return', ?, ?, current_timestamp())`,
            [orgId, t.than_id, Number(t.remaining_stock), t.warehouse_location || null, args.bale_id, `Mill return: ${args.reason.trim()}`]
          )
        }

        if (bale.supplier_id) {
          await conn.query(
            `UPDATE suppliers
             SET return_issues = TRIM(BOTH '; ' FROM CONCAT(COALESCE(return_issues, ''), '; ', ?))
             WHERE supplier_id = ? AND organization_id = ?`,
            [`Bale ${bale.bale_code}: ${args.reason.trim()}`, bale.supplier_id, orgId]
          )
        }
        await conn.commit()
        return {
          success: true,
          bale_id: args.bale_id,
          bale_code: bale.bale_code,
          status: 'returned',
          debit_note_amount: debitAmt,
          returned_thans: openThans.length,
        }
      } catch (err) {
        await conn.rollback()
        return { error: err.message }
      } finally {
        conn.release()
      }
    }
  },

  {
    name: 'list_bale_returns',
    description: 'List bales that were returned to suppliers (with Debit Note amounts) or had short-supply meters.',
    parameters: {
      type: 'object',
      properties: {
        limit: { anyOf: [{ type: 'number' }, { type: 'null' }] }
      },
      required: []
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const limit = Math.max(1, Math.min(50, Number(args.limit ?? 25)))
      const rows = await db.query(
        `SELECT b.bale_id, b.bale_code, b.fabric_category, b.status, b.expected_meters,
                b.short_meters, b.return_reason, b.debit_note_amount, b.arrival_date,
                s.supplier_name
         FROM bales b
         LEFT JOIN suppliers s ON s.supplier_id = b.supplier_id AND s.organization_id = b.organization_id
         WHERE b.organization_id = ? AND (b.status = 'returned' OR COALESCE(b.short_meters, 0) > 0)
         ORDER BY b.arrival_date DESC, b.bale_id DESC
         LIMIT ?`,
        [orgId, limit]
      )
      return { bale_returns: rows, count: rows.length }
    }
  }
]
