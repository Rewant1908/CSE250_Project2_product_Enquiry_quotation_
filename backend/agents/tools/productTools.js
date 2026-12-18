// backend/agents/tools/productTools.js
// Real DB schema for products (verified from backend/routes/products.js):
//   TABLE: products
//     product_id, product_name, category, base_price
//   NO: description, unit, created_at, updated_at columns
//
// Real DB schema for thans (verified from memoryManager + operations route):
//   TABLE: thans
//     than_id, product_id, fabric_type, color, design,
//     cost_per_meter, selling_price, remaining_stock,
//     movement_speed, status, warehouse_location, updated_at
//   NO: than_name, total_quantity, purchase_price_per_unit, sale_price_per_unit
//
// NULL SAFETY: Claude passes explicit null for optional params it doesn't need.
// All optional params use anyOf:[type, null] so the API validator accepts null.

import { getOrgId } from '../../tenantContext.js'

export const productTools = [
  {
    name: 'list_products',
    description: 'List all products with optional category filter. Pass a category string to filter, or omit/null to list all.',
    parameters: { type: 'object', properties: {
      category: {
        anyOf: [{ type: 'string' }, { type: 'null' }],
        description: 'Optional category to filter by. Pass null or omit to list all products.'
      },
      limit: {
        anyOf: [{ type: 'number' }, { type: 'null' }],
        description: 'Max results. Default 30.'
      }
    }, required: [] },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const limit = (args.limit != null) ? args.limit : 30
      const rows = (args.category && typeof args.category === 'string')
        ? await db.query(
            `SELECT product_id, product_name, category, base_price, hsn_code, min_order_qty, bale_price, cut_price
             FROM products WHERE organization_id = ? AND category = ? ORDER BY product_name LIMIT ?`,
            [orgId, args.category, limit]
          )
        : await db.query(
            `SELECT product_id, product_name, category, base_price, hsn_code, min_order_qty, bale_price, cut_price
             FROM products WHERE organization_id = ? ORDER BY product_name LIMIT ?`,
            [orgId, limit]
          )
      return { products: rows, count: rows.length }
    }
  },

  {
    name: 'add_product',
    description: 'Add a new product to the catalogue. Use when user says add product, create product, or new product.',
    parameters: { type: 'object', properties: {
      product_name:  { type: 'string' },
      category:      { type: 'string' },
      base_price:    { type: 'number' },
      hsn_code:      { anyOf: [{ type: 'string' }, { type: 'null' }] },
      min_order_qty: { anyOf: [{ type: 'number' }, { type: 'null' }] },
      bale_price:    { anyOf: [{ type: 'number' }, { type: 'null' }] },
      cut_price:     { anyOf: [{ type: 'number' }, { type: 'null' }] }
    }, required: ['product_name', 'category', 'base_price'] },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const result = await db.query(
        `INSERT INTO products (organization_id, product_name, category, base_price, hsn_code, min_order_qty, bale_price, cut_price)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          orgId,
          args.product_name,
          args.category,
          args.base_price,
          args.hsn_code || null,
          args.min_order_qty ?? 1,
          args.bale_price ?? null,
          args.cut_price ?? null
        ]
      )
      return {
        success: true,
        product_id: Number(result.insertId),
        product_name: args.product_name,
        message: `Product "${args.product_name}" added with ID ${Number(result.insertId)}.`
      }
    }
  },

  {
    name: 'update_product',
    description: 'Update product details like price, category, HSN, MOQ, or bale/cut pricing.',
    parameters: { type: 'object', properties: {
      product_id:    { type: 'number' },
      product_name:  { anyOf: [{ type: 'string' }, { type: 'null' }] },
      base_price:    { anyOf: [{ type: 'number' }, { type: 'null' }] },
      category:      { anyOf: [{ type: 'string' }, { type: 'null' }] },
      hsn_code:      { anyOf: [{ type: 'string' }, { type: 'null' }] },
      min_order_qty: { anyOf: [{ type: 'number' }, { type: 'null' }] },
      bale_price:    { anyOf: [{ type: 'number' }, { type: 'null' }] },
      cut_price:     { anyOf: [{ type: 'number' }, { type: 'null' }] }
    }, required: ['product_id'] },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const fields = []; const vals = []
      if (args.product_name) { fields.push('product_name = ?'); vals.push(args.product_name) }
      if (args.base_price  ) { fields.push('base_price = ?');   vals.push(args.base_price)   }
      if (args.category    ) { fields.push('category = ?');     vals.push(args.category)     }
      if (args.hsn_code !== undefined)      { fields.push('hsn_code = ?');      vals.push(args.hsn_code) }
      if (args.min_order_qty !== undefined) { fields.push('min_order_qty = ?'); vals.push(args.min_order_qty) }
      if (args.bale_price !== undefined)    { fields.push('bale_price = ?');    vals.push(args.bale_price) }
      if (args.cut_price !== undefined)     { fields.push('cut_price = ?');     vals.push(args.cut_price) }
      if (!fields.length) return { error: 'No fields to update.' }
      vals.push(args.product_id, orgId)
      await db.query(
        `UPDATE products SET ${fields.join(', ')} WHERE product_id = ? AND organization_id = ?`, vals
      )
      return { success: true, product_id: args.product_id, updated_fields: fields.map(f => f.split(' ')[0]) }
    }
  },

  {
    name: 'update_stock_quantity',
    description: 'Manually adjust remaining_stock for a than (bale). Use when user says update stock, set stock to X, or adjust inventory.',
    parameters: { type: 'object', properties: {
      than_id:   { type: 'number' },
      new_stock: { type: 'number' },
      reason:    { anyOf: [{ type: 'string' }, { type: 'null' }] }
    }, required: ['than_id', 'new_stock'] },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const rows = await db.query(
        `SELECT than_id, fabric_type, color, remaining_stock FROM thans WHERE than_id = ? AND organization_id = ?`,
        [args.than_id, orgId]
      )
      const than = rows[0]
      if (!than) return { error: `Than #${args.than_id} not found` }
      const oldStock = Number(than.remaining_stock)
      const isRemnant = args.new_stock > 0 && args.new_stock < 3 ? 1 : 0
      await db.query(
        `UPDATE thans SET remaining_stock = ?, is_remnant = GREATEST(is_remnant, ?), updated_at = NOW() WHERE than_id = ? AND organization_id = ?`,
        [args.new_stock, isRemnant, args.than_id, orgId]
      )
      await db.query(
        `INSERT INTO inventory_movements (organization_id, than_id, movement_type, quantity, notes, movement_date)
         VALUES (?, ?, 'adjustment', ?, ?, NOW())`,
        [orgId, args.than_id, Math.abs(args.new_stock - oldStock) || 0.01, `${args.reason || 'Manual adjustment by AI agent'} (old=${oldStock}m -> new=${args.new_stock}m)`]
      )
      return { success: true, than_id: args.than_id, old_stock: oldStock, new_stock: args.new_stock }
    }
  },

  {
    name: 'get_product_by_name',
    description: 'Search for a product by name and return its ID and details.',
    parameters: { type: 'object', properties: {
      name: { type: 'string' }
    }, required: ['name'] },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const rows = await db.query(
        `SELECT product_id, product_name, category, base_price
         FROM products WHERE organization_id = ? AND product_name LIKE ? LIMIT 5`,
        [orgId, `%${args.name}%`]
      )
      return { products: rows, count: rows.length }
    }
  },

  {
    name: 'delete_product',
    description: 'Delete a product from the catalogue by product_id. Use when user says delete product or remove product.',
    parameters: {
      type: 'object',
      properties: {
        product_id: { type: 'number', description: 'Product ID to delete.' }
      },
      required: ['product_id']
    },
    execute: async (args, db) => {
      const orgId = getOrgId(1)
      const [existing] = await db.query(
        'SELECT product_id, product_name FROM products WHERE product_id = ? AND organization_id = ?',
        [args.product_id, orgId]
      )
      if (!existing) return { error: `Product #${args.product_id} not found.` }
      await db.query(
        'DELETE FROM products WHERE product_id = ? AND organization_id = ?',
        [args.product_id, orgId]
      )
      return {
        success: true,
        product_id: args.product_id,
        product_name: existing.product_name,
        message: `Product "${existing.product_name}" (ID #${args.product_id}) successfully deleted.`
      }
    }
  }
]
