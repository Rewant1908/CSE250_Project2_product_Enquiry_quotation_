import React from 'react'

const badgeColor = (kind) => {
    switch (kind) {
        case 'urgent':
        case 'rejected':
        case 'cancelled':
            return { bg: '#fee2e2', fg: '#991b1b' }
        case 'high':
        case 'hold':
        case 'rework':
        case 'quarantine':
            return { bg: '#fef3c7', fg: '#92400e' }
        case 'accepted':
        case 'completed':
        case 'approved':
        case 'active':
            return { bg: '#dcfce7', fg: '#166534' }
        default:
            return { bg: '#e0e7ff', fg: '#3730a3' }
    }
}

export function StatusPill({ value }) {
    const { bg, fg } = badgeColor(String(value || '').toLowerCase())
    return (
        <span style={{
            display: 'inline-block',
            padding: '2px 8px',
            borderRadius: '999px',
            fontSize: '0.75rem',
            fontWeight: 600,
            backgroundColor: bg,
            color: fg,
            textTransform: 'capitalize',
        }}>
            {String(value || '-').replace(/_/g, ' ')}
        </span>
    )
}

export default function WeavingOverviewPanel({
    overview,
    orders,
    isApprover,
    onTogglePolicy,
    onSelectOrder,
}) {
    if (!overview) {
        return <div className="card"><p>Loading weaving overview…</p></div>
    }

    const alerts = overview.queue_alerts || {}
    const policy = overview.policy || {}
    const rollStats = overview.grey_rolls || {}
    const openOrders = (orders || []).filter((o) => !['completed', 'cancelled'].includes(o.status))

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                gap: '12px',
            }}>
                <div className="card" style={{ margin: 0 }}>
                    <div style={{ fontSize: '0.8rem', opacity: 0.75 }}>Open Production Orders</div>
                    <div style={{ fontSize: '1.6rem', fontWeight: 700 }}>{overview.wip?.open_orders ?? 0}</div>
                    <div style={{ fontSize: '0.78rem', opacity: 0.8 }}>
                        WIP: {overview.wip?.produced_qty ?? 0} / {overview.wip?.planned_qty ?? 0} m
                    </div>
                </div>
                <div className="card" style={{ margin: 0 }}>
                    <div style={{ fontSize: '0.8rem', opacity: 0.75 }}>Overdue / Shortage / Loom Conflicts</div>
                    <div style={{ fontSize: '1.6rem', fontWeight: 700, color: (alerts.overdue_count || alerts.shortage_count || alerts.loom_conflict_count) ? '#b91c1c' : '#166534' }}>
                        {(alerts.overdue_count || 0)} / {(alerts.shortage_count || 0)} / {(alerts.loom_conflict_count || 0)}
                    </div>
                    <div style={{ fontSize: '0.78rem', opacity: 0.8 }}>Late · Shortages · Conflicts</div>
                </div>
                <div className="card" style={{ margin: 0 }}>
                    <div style={{ fontSize: '0.8rem', opacity: 0.75 }}>Loom Fleet</div>
                    <div style={{ fontSize: '1.6rem', fontWeight: 700 }}>
                        {overview.looms?.busy ?? 0} / {overview.looms?.active ?? 0}
                    </div>
                    <div style={{ fontSize: '0.78rem', opacity: 0.8 }}>
                        Busy / Active ({overview.looms?.maintenance ?? 0} Maint.)
                    </div>
                </div>
                <div className="card" style={{ margin: 0 }}>
                    <div style={{ fontSize: '0.8rem', opacity: 0.75 }}>Approved Yarn Stock</div>
                    <div style={{ fontSize: '1.6rem', fontWeight: 700 }}>
                        {Number(overview.yarn?.approved_qty || 0).toFixed(1)}
                    </div>
                    <div style={{ fontSize: '0.78rem', opacity: 0.8 }}>
                        Quarantined: {Number(overview.yarn?.quarantine_qty || 0).toFixed(1)} across {overview.yarn?.lot_count || 0} lots
                    </div>
                </div>
                <div className="card" style={{ margin: 0 }}>
                    <div style={{ fontSize: '0.8rem', opacity: 0.75 }}>Grey Rolls &amp; Quality Holds</div>
                    <div style={{ fontSize: '1.6rem', fontWeight: 700 }}>
                        {rollStats.accepted?.count || 0} Acc. / {overview.quality_holds || 0} Hold
                    </div>
                    <div style={{ fontSize: '0.78rem', opacity: 0.8 }}>
                        Uninspected: {rollStats.uninspected?.count || 0} · Rejected: {rollStats.rejected?.count || 0}
                    </div>
                </div>
            </div>

            <div className="card" style={{ margin: 0 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
                    <div>
                        <h3 style={{ margin: 0 }}>Tenant Weaving Policy Guardrails</h3>
                        <p style={{ margin: '4px 0 0', fontSize: '0.85rem', opacity: 0.8 }}>
                            Configure whether uninspected grey rolls enter sellable stock or beams allow concurrent runs.
                        </p>
                    </div>
                    <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap' }}>
                        <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: isApprover ? 'pointer' : 'not-allowed' }}>
                            <input
                                type="checkbox"
                                checked={Boolean(policy.sell_uninspected_grey)}
                                disabled={!isApprover}
                                onChange={(e) => onTogglePolicy({ sell_uninspected_grey: e.target.checked })}
                            />
                            <span>Allow selling uninspected grey rolls</span>
                        </label>
                        <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: isApprover ? 'pointer' : 'not-allowed' }}>
                            <input
                                type="checkbox"
                                checked={Boolean(policy.allow_concurrent_beam)}
                                disabled={!isApprover}
                                onChange={(e) => onTogglePolicy({ allow_concurrent_beam: e.target.checked })}
                            />
                            <span>Allow beam across concurrent runs</span>
                        </label>
                        <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: isApprover ? 'pointer' : 'not-allowed' }}>
                            <input
                                type="checkbox"
                                checked={Boolean(policy.allow_complete_with_hold_rework)}
                                disabled={!isApprover}
                                onChange={(e) => onTogglePolicy({ allow_complete_with_hold_rework: e.target.checked })}
                            />
                            <span>Allow completing orders with hold/rework rolls</span>
                        </label>
                    </div>
                </div>
            </div>

            <div className="card" style={{ margin: 0 }}>
                <h3 style={{ marginTop: 0 }}>Active Production Queue</h3>
                {openOrders.length === 0 ? (
                    <p style={{ opacity: 0.75 }}>No open weaving production orders yet. Create one under Orders &amp; Shifts.</p>
                ) : (
                    <div style={{ overflowX: 'auto' }}>
                        <table className="detail-table">
                            <thead>
                                <tr>
                                    <th>Order #</th>
                                    <th>Construction</th>
                                    <th>Loom</th>
                                    <th>Priority</th>
                                    <th>Status</th>
                                    <th>Due Date</th>
                                    <th>Produced / Planned</th>
                                    <th>Alerts</th>
                                    <th>Action</th>
                                </tr>
                            </thead>
                            <tbody>
                                {openOrders.map((o) => (
                                    <tr key={o.production_order_id}>
                                        <td><strong>{o.order_number}</strong></td>
                                        <td>{o.construction_code} · {o.construction_name}</td>
                                        <td>{o.loom_code || <span style={{ opacity: 0.6 }}>Unassigned</span>}</td>
                                        <td><StatusPill value={o.priority} /></td>
                                        <td><StatusPill value={o.status} /></td>
                                        <td>{o.due_date || '—'}</td>
                                        <td>{Number(o.produced_qty).toFixed(1)} / {Number(o.planned_qty).toFixed(1)} {o.unit}</td>
                                        <td>
                                            <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
                                                {o.is_overdue && <span style={{ background: '#fee2e2', color: '#991b1b', padding: '2px 6px', borderRadius: '6px', fontSize: '0.72rem' }}>OVERDUE</span>}
                                                {o.material_shortage && <span style={{ background: '#fef3c7', color: '#92400e', padding: '2px 6px', borderRadius: '6px', fontSize: '0.72rem' }}>YARN SHORTAGE</span>}
                                                {!o.is_overdue && !o.material_shortage && <span style={{ opacity: 0.6, fontSize: '0.75rem' }}>OK</span>}
                                            </div>
                                        </td>
                                        <td>
                                            <button className="btn btn-secondary" onClick={() => onSelectOrder(o.production_order_id)}>
                                                Open
                                            </button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>
        </div>
    )
}
