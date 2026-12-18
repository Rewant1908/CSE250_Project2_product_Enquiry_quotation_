// backend/agents/tools/weavingTools.js
// Specialist AI tools for the Grey-Fabric Weaving vertical.
// All tools enforce tenant isolation (getOrgId / getTenantContext) and RBAC
// (PERMISSION_ROLES) and delegate mutations to shared domain services.

import { getOrgId, getTenantContext } from '../../tenantContext.js';
import { PERMISSION_ROLES } from '../../middleware/checkPermission.js';
import * as production from '../../services/weaving/weavingProductionService.js';
import * as masters from '../../services/weaving/weavingMasterService.js';
import * as stock from '../../services/weaving/weavingStockService.js';
import * as rollQc from '../../services/weaving/weavingRollQcService.js';

function assertWeavingPerm(perm) {
    const ctx = getTenantContext();
    const role = ctx?.role;
    const allowed = PERMISSION_ROLES[perm];
    if (!role || !Array.isArray(allowed) || !allowed.includes(role)) {
        const err = new Error(`Forbidden: missing permission "${perm}" for weaving tool (role: ${role || 'unknown'})`);
        err.status = 403;
        throw err;
    }
    return {
        orgId: Number(ctx?.orgId || getOrgId(1)),
        actor: {
            user_id: ctx?.userId || null,
            username: ctx?.username || 'ai-agent',
            role,
        },
    };
}

export const weavingTools = [
    {
        name: 'get_weaving_production_status',
        description:
            'Returns grey-fabric weaving production orders with actual produced/received quantities, ' +
            'theoretical yarn estimates vs actual yarn issued, overdue/shortage flags, and roll counts. ' +
            'Clearly distinguishes [ACTUAL] recorded values from [ESTIMATE] planned yarn figures.',
        parameters: {
            type: 'object',
            properties: {
                status: {
                    anyOf: [
                        { type: 'string', enum: ['draft', 'planned', 'released', 'in_progress', 'partially_produced', 'completed', 'cancelled'] },
                        { type: 'null' },
                    ],
                    description: 'Optional status filter.',
                },
                order_id: {
                    anyOf: [{ type: 'number' }, { type: 'null' }],
                    description: 'Optional specific production_order_id for full detail and costing.',
                },
            },
            required: [],
        },
        execute: async (args, db) => {
            const { orgId } = assertWeavingPerm('WEAVING_VIEW');
            if (args.order_id) {
                const detail = await production.getProductionOrderDetail(db, orgId, Number(args.order_id));
                const costing = await rollQc.getOrderCostingSummary(db, orgId, Number(args.order_id));
                return {
                    organization_id: orgId,
                    basis_note: 'planned_warp_qty and planned_weft_qty are [ESTIMATE] from construction recipe; issued/consumed yarn, produced_qty, received_roll_qty, and recorded costs are [ACTUAL].',
                    detail,
                    costing,
                };
            }
            const orders = await production.listProductionOrders(db, orgId, {
                status: args.status || undefined,
            });
            return {
                organization_id: orgId,
                basis_note: 'planned_warp_qty and planned_weft_qty are [ESTIMATE]; actual_warp_issued_qty, actual_weft_issued_qty, produced_qty, and received_roll_qty are [ACTUAL].',
                count: orders.length,
                orders: orders.slice(0, 30),
            };
        },
    },

    {
        name: 'get_weaving_yarn_shortages',
        description:
            'Checks open weaving production orders for approved yarn shortages and summarizes available yarn lots by spec.',
        parameters: {
            type: 'object',
            properties: {
                include_quarantined_lots: {
                    anyOf: [{ type: 'boolean' }, { type: 'null' }],
                    description: 'Include quarantine/rejected yarn lots in inventory list. Default false.',
                },
            },
            required: [],
        },
        execute: async (args, db) => {
            const { orgId } = assertWeavingPerm('WEAVING_VIEW');
            const [orders, lots] = await Promise.all([
                production.listProductionOrders(db, orgId),
                masters.listYarnLots(db, orgId, {
                    quality_status: args.include_quarantined_lots ? undefined : 'approved',
                    available_only: true,
                }),
            ]);
            const shortageOrders = orders
                .filter((o) => o.material_shortage)
                .map((o) => ({
                    production_order_id: o.production_order_id,
                    order_number: o.order_number,
                    construction_code: o.construction_code,
                    status: o.status,
                    due_date: o.due_date,
                    planned_warp_estimate: o.planned_warp_qty,
                    actual_warp_issued: o.actual_warp_issued_qty,
                    store_warp_available: o.store_warp_available_qty,
                    warp_shortage_qty: o.warp_shortage_qty,
                    planned_weft_estimate: o.planned_weft_qty,
                    actual_weft_issued: o.actual_weft_issued_qty,
                    store_weft_available: o.store_weft_available_qty,
                    weft_shortage_qty: o.weft_shortage_qty,
                }));

            return {
                organization_id: orgId,
                basis_note: 'Shortages compare [ESTIMATE] remaining planned yarn requirement against [ACTUAL] approved store lot available_qty.',
                shortage_order_count: shortageOrders.length,
                shortage_orders: shortageOrders,
                available_lots: lots.slice(0, 40),
            };
        },
    },

    {
        name: 'get_weaving_loom_schedule',
        description:
            'Lists weaving looms, their operational status, active order assignments, active warp beams, and any loom conflicts.',
        parameters: {
            type: 'object',
            properties: {},
            required: [],
        },
        execute: async (_args, db) => {
            const { orgId } = assertWeavingPerm('WEAVING_VIEW');
            const [looms, overview, beams] = await Promise.all([
                masters.listLooms(db, orgId),
                production.getWeavingOverview(db, orgId),
                production.listBeams(db, orgId),
            ]);
            return {
                organization_id: orgId,
                looms,
                active_beams: beams.filter((b) => ['prepared', 'assigned', 'in_use'].includes(b.status)),
                loom_conflicts: overview.queue_alerts?.loom_conflicts || [],
            };
        },
    },

    {
        name: 'get_weaving_wip_and_quality_summary',
        description:
            'Returns weaving WIP totals, grey-fabric roll breakdown by inspection status (uninspected, accepted, hold, rework, rejected), and defect analytics by loom and order.',
        parameters: {
            type: 'object',
            properties: {},
            required: [],
        },
        execute: async (_args, db) => {
            const { orgId } = assertWeavingPerm('WEAVING_VIEW');
            const [overview, analytics, recentRolls] = await Promise.all([
                production.getWeavingOverview(db, orgId),
                rollQc.getDefectAnalytics(db, orgId),
                rollQc.listGreyRolls(db, orgId),
            ]);
            return {
                organization_id: orgId,
                policy: overview.policy,
                wip: overview.wip,
                grey_rolls_by_status: overview.grey_rolls,
                quality_holds_count: overview.quality_holds,
                defect_analytics: analytics,
                recent_rolls: recentRolls.slice(0, 20),
            };
        },
    },

    {
        name: 'create_weaving_production_draft',
        description:
            'Low-risk action: creates a new weaving production order in DRAFT status using an existing fabric construction. ' +
            'Does NOT release to floor or deduct yarn.',
        parameters: {
            type: 'object',
            properties: {
                construction_id: { type: 'number', description: 'Fabric construction ID' },
                planned_qty: { type: 'number', description: 'Planned output quantity' },
                due_date: { anyOf: [{ type: 'string' }, { type: 'null' }], description: 'YYYY-MM-DD' },
                priority: { anyOf: [{ type: 'string', enum: ['low', 'normal', 'high', 'urgent'] }, { type: 'null' }] },
                loom_id: { anyOf: [{ type: 'number' }, { type: 'null' }] },
                notes: { anyOf: [{ type: 'string' }, { type: 'null' }] },
            },
            required: ['construction_id', 'planned_qty'],
        },
        execute: async (args, db) => {
            const { orgId, actor } = assertWeavingPerm('WEAVING_PLAN_ORDER');
            const order = await production.createProductionOrder(db, orgId, { ...args, status: 'draft' }, actor);
            return {
                success: true,
                message: `Created draft weaving order ${order.order_number} (planned ${order.planned_qty} ${order.unit}; [ESTIMATE] warp ${order.planned_warp_qty}, weft ${order.planned_weft_qty}).`,
                order,
            };
        },
    },

    {
        name: 'release_weaving_production_order',
        description:
            'High-impact action: transitions a weaving production order to released (or cancelled). ' +
            'REQUIRES explicit user confirmation (confirmed: true). If confirmed is not true, returns confirmation_required without modifying state.',
        parameters: {
            type: 'object',
            properties: {
                production_order_id: { type: 'number' },
                target_status: { type: 'string', enum: ['released', 'cancelled'] },
                loom_id: { anyOf: [{ type: 'number' }, { type: 'null' }] },
                reason: { anyOf: [{ type: 'string' }, { type: 'null' }] },
                confirmed: { type: 'boolean', description: 'Must be true only after user explicitly confirms.' },
            },
            required: ['production_order_id', 'target_status', 'confirmed'],
        },
        execute: async (args, db) => {
            const { orgId, actor } = assertWeavingPerm('WEAVING_PLAN_ORDER');
            if (args.confirmed !== true) {
                const detail = await production.getProductionOrderDetail(db, orgId, Number(args.production_order_id));
                return {
                    confirmation_required: true,
                    action: 'release_weaving_production_order',
                    message: `Explicit confirmation is required before setting order ${detail.order.order_number} to "${args.target_status}". Please ask the user to confirm.`,
                    order_number: detail.order.order_number,
                    current_status: detail.order.status,
                    requested_status: args.target_status,
                };
            }
            const order = await production.transitionProductionOrder(db, orgId, Number(args.production_order_id), args, actor);
            return {
                success: true,
                order,
            };
        },
    },

    {
        name: 'issue_yarn_to_weaving_order',
        description:
            'Stock-mutating action: issues yarn from a specific yarn lot to a weaving production order or beam. ' +
            'REQUIRES explicit user confirmation (confirmed: true) and idempotency_key.',
        parameters: {
            type: 'object',
            properties: {
                yarn_lot_id: { type: 'number' },
                production_order_id: { type: 'number' },
                beam_id: { anyOf: [{ type: 'number' }, { type: 'null' }] },
                quantity: { type: 'number' },
                unit: { type: 'string', enum: ['kg', 'cone', 'bag', 'lb'] },
                reason: { anyOf: [{ type: 'string' }, { type: 'null' }] },
                idempotency_key: { type: 'string' },
                confirmed: { type: 'boolean', description: 'Must be true only after user explicitly confirms yarn issue.' },
            },
            required: ['yarn_lot_id', 'production_order_id', 'quantity', 'unit', 'idempotency_key', 'confirmed'],
        },
        execute: async (args, db) => {
            const { orgId, actor } = assertWeavingPerm('WEAVING_ISSUE_MATERIAL');
            if (args.confirmed !== true) {
                return {
                    confirmation_required: true,
                    action: 'issue_yarn_to_weaving_order',
                    message: `Explicit confirmation is required before issuing ${args.quantity} ${args.unit} from yarn_lot_id=${args.yarn_lot_id} to production_order_id=${args.production_order_id}.`,
                };
            }
            return await stock.issueYarn(db, orgId, args, actor);
        },
    },
];
