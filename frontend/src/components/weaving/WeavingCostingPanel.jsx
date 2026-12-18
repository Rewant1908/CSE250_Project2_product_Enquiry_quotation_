import React, { useState, useEffect } from 'react'
import API from '../../api'

export default function WeavingCostingPanel({
    orders,
    selectedOrderId,
    setSelectedOrderId,
    isApprover,
    onRefresh,
    onNotify,
}) {
    const [costing, setCosting] = useState(null)
    const [reconciliation, setReconciliation] = useState(null)
    const [costForm, setCostForm] = useState({ cost_type: 'labor', amount: '', description: '' })

    useEffect(() => {
        let active = true
        if (!selectedOrderId) return
        Promise.all([
            API.get(`/weaving/orders/${selectedOrderId}/costing`),
            API.get(`/weaving/orders/${selectedOrderId}/reconciliation`),
        ])
            .then(([cRes, rRes]) => {
                if (!active) return
                setCosting(cRes.data.costing)
                setReconciliation(rRes.data.reconciliation)
            })
            .catch((err) => { if (active) onNotify('error', err?.response?.data?.error || 'Failed to load costing') })
        return () => { active = false }
    }, [selectedOrderId, onNotify])

    const handleAddCost = async (e) => {
        e.preventDefault()
        if (!selectedOrderId) return
        try {
            const res = await API.post(`/weaving/orders/${selectedOrderId}/cost-entries`, {
                ...costForm,
                amount: Number(costForm.amount),
            })
            setCosting(res.data.costing)
            setCostForm({ cost_type: 'labor', amount: '', description: '' })
            onNotify('success', 'Conversion cost entry recorded')
            await onRefresh()
        } catch (err) {
            onNotify('error', err?.response?.data?.error || 'Failed to add cost entry')
        }
    }

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div className="card" style={{ margin: 0 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                    <h3 style={{ margin: 0 }}>Planned vs Actual Costing &amp; Yield Variance</h3>
                    <select className="input" style={{ maxWidth: '340px' }} value={selectedOrderId || ''} onChange={(e) => setSelectedOrderId(e.target.value ? Number(e.target.value) : '')}>
                        <option value="">Select Production Order…</option>
                        {orders.map((o) => (
                            <option key={o.production_order_id} value={o.production_order_id}>
                                {o.order_number} · {o.construction_code} ({o.status})
                            </option>
                        ))}
                    </select>
                </div>
            </div>

            {selectedOrderId && costing && (
                <>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px' }}>
                        <div className="card" style={{ margin: 0 }}>
                            <div style={{ fontSize: '0.8rem', opacity: 0.75 }}>Total Recorded Cost</div>
                            <div style={{ fontSize: '1.5rem', fontWeight: 700 }}>₹{Number(costing.totals.total_recorded_cost).toFixed(2)}</div>
                            <div style={{ fontSize: '0.78rem', opacity: 0.8 }}>
                                Yarn ₹{Number(costing.yarn.total_yarn_cost).toFixed(2)} + Conv ₹{Number(costing.conversion_costs.total_conversion_cost).toFixed(2)}
                            </div>
                        </div>
                        <div className="card" style={{ margin: 0 }}>
                            <div style={{ fontSize: '0.8rem', opacity: 0.75 }}>Cost / Produced {costing.unit}</div>
                            <div style={{ fontSize: '1.5rem', fontWeight: 700 }}>
                                {costing.totals.cost_per_output_unit !== null ? `₹${costing.totals.cost_per_output_unit}` : 'Incomplete'}
                            </div>
                            <div style={{ fontSize: '0.78rem', opacity: 0.8 }}>
                                Basis: {costing.totals.output_basis.replace(/_/g, ' ')}
                            </div>
                        </div>
                        <div className="card" style={{ margin: 0 }}>
                            <div style={{ fontSize: '0.8rem', opacity: 0.75 }}>Warp / Weft Variance (Actual - Est.)</div>
                            <div style={{ fontSize: '1.1rem', fontWeight: 700 }}>
                                Warp: {costing.yarn.warp_variance >= 0 ? `+${costing.yarn.warp_variance}` : costing.yarn.warp_variance} ·
                                Weft: {costing.yarn.weft_variance >= 0 ? `+${costing.yarn.weft_variance}` : costing.yarn.weft_variance}
                            </div>
                            <div style={{ fontSize: '0.78rem', opacity: 0.8 }}>
                                Yield: {costing.yield_and_waste.output_per_yarn_unit ?? '—'} {costing.unit}/yarn unit · Waste {costing.yield_and_waste.reported_waste_qty}
                            </div>
                        </div>
                    </div>

                    {costing.totals.missing_cost_components.length > 0 && (
                        <div className="card" style={{ margin: 0, borderLeft: '4px solid #d97706' }}>
                            <strong>Incomplete Cost Basis Notice:</strong> The following recorded cost components are missing or zero and are NOT estimated automatically:{' '}
                            <code>{costing.totals.missing_cost_components.join(', ')}</code>
                        </div>
                    )}

                    <div className="card" style={{ margin: 0 }}>
                        <h4 style={{ marginTop: 0 }}>Recorded Conversion Costs (Labor / Overhead / Power / Sizing)</h4>
                        {isApprover && (
                            <form onSubmit={handleAddCost} className="form-grid" style={{ marginBottom: '12px' }}>
                                <select className="input" value={costForm.cost_type} onChange={(e) => setCostForm({ ...costForm, cost_type: e.target.value })}>
                                    <option value="labor">labor</option>
                                    <option value="overhead">overhead</option>
                                    <option value="power">power</option>
                                    <option value="sizing">sizing</option>
                                    <option value="other">other</option>
                                </select>
                                <input className="input" type="number" step="0.01" min="0" placeholder="Amount (₹) *" value={costForm.amount} onChange={(e) => setCostForm({ ...costForm, amount: e.target.value })} required />
                                <input className="input" placeholder="Description" value={costForm.description} onChange={(e) => setCostForm({ ...costForm, description: e.target.value })} />
                                <button className="btn btn-primary" type="submit">Record Cost Entry</button>
                            </form>
                        )}
                        <table className="detail-table">
                            <thead><tr><th>Date</th><th>Type</th><th>Amount</th><th>Description</th></tr></thead>
                            <tbody>
                                {costing.conversion_costs.entries.length === 0 ? (
                                    <tr><td colSpan="4" style={{ opacity: 0.7 }}>No conversion cost entries recorded for this order.</td></tr>
                                ) : costing.conversion_costs.entries.map((c) => (
                                    <tr key={c.cost_entry_id}>
                                        <td>{c.incurred_date}</td>
                                        <td>{c.cost_type}</td>
                                        <td>₹{Number(c.amount).toFixed(2)}</td>
                                        <td>{c.description || '—'}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>

                    {reconciliation && (
                        <div className="card" style={{ margin: 0 }}>
                            <h4 style={{ marginTop: 0 }}>End-to-End Material &amp; Stock Reconciliation</h4>
                            {!reconciliation.yarn_reconciliation.units_comparable && (
                                <p style={{ color: '#b45309', fontSize: '0.85rem', marginTop: 0 }}>
                                    <strong>Mixed Yarn Units:</strong> {reconciliation.yarn_reconciliation.unit_comparison_note}
                                </p>
                            )}
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '16px' }}>
                                <div>
                                    <strong>Yarn Funnel (Separate Warp &amp; Weft Units)</strong>
                                    <table className="detail-table" style={{ marginTop: '6px' }}>
                                        <thead><tr><th>Stream</th><th>Store Net</th><th>Shift Reported</th><th>Est. Planned</th><th>Store − Shift</th></tr></thead>
                                        <tbody>
                                            <tr>
                                                <td>Warp ({reconciliation.yarn_reconciliation.warp.unit})</td>
                                                <td><strong>{reconciliation.yarn_reconciliation.warp.store_net_consumed}</strong></td>
                                                <td>{reconciliation.yarn_reconciliation.warp.shift_reported_consumed}</td>
                                                <td>[{reconciliation.yarn_reconciliation.warp.planned_estimate}]</td>
                                                <td>{reconciliation.yarn_reconciliation.warp.store_vs_shift_diff}</td>
                                            </tr>
                                            <tr>
                                                <td>Weft ({reconciliation.yarn_reconciliation.weft.unit})</td>
                                                <td><strong>{reconciliation.yarn_reconciliation.weft.store_net_consumed}</strong></td>
                                                <td>{reconciliation.yarn_reconciliation.weft.shift_reported_consumed}</td>
                                                <td>[{reconciliation.yarn_reconciliation.weft.planned_estimate}]</td>
                                                <td>{reconciliation.yarn_reconciliation.weft.store_vs_shift_diff}</td>
                                            </tr>
                                            {reconciliation.yarn_reconciliation.units_comparable && (
                                                <tr>
                                                    <td><strong>Combined ({reconciliation.yarn_reconciliation.warp_unit})</strong></td>
                                                    <td><strong>{reconciliation.yarn_reconciliation.store_net_consumed}</strong></td>
                                                    <td>{reconciliation.yarn_reconciliation.shift_reported_yarn_total}</td>
                                                    <td>[{reconciliation.yarn_reconciliation.planned_estimate_total}]</td>
                                                    <td>{reconciliation.yarn_reconciliation.store_vs_shift_diff}</td>
                                                </tr>
                                            )}
                                            <tr>
                                                <td colSpan="5" style={{ fontSize: '0.8rem', opacity: 0.85 }}>
                                                    Shift Waste: {reconciliation.yarn_reconciliation.shift_reported_waste} ·
                                                    Warp Yield: {costing.yield_and_waste.output_per_warp_unit ?? '—'} {reconciliation.unit}/{reconciliation.yarn_reconciliation.warp_unit} ·
                                                    Weft Yield: {costing.yield_and_waste.output_per_weft_unit ?? '—'} {reconciliation.unit}/{reconciliation.yarn_reconciliation.weft_unit}
                                                </td>
                                            </tr>
                                        </tbody>
                                    </table>
                                </div>
                                <div>
                                    <strong>Output Funnel (Shift → Grey Rolls → Warehouse Thans)</strong>
                                    <table className="detail-table" style={{ marginTop: '6px' }}>
                                        <tbody>
                                            <tr><td>Shift Reported Produced</td><td>{reconciliation.output_reconciliation.shift_reported_produced} {reconciliation.unit}</td></tr>
                                            <tr><td>Grey Rolls Measured Total</td><td>{reconciliation.output_reconciliation.grey_rolls_received} {reconciliation.unit} (Δ {reconciliation.output_reconciliation.shift_vs_received_delta})</td></tr>
                                            <tr><td>QC Accepted / Uninspected / Hold / Rejected</td><td>{reconciliation.output_reconciliation.qc_breakdown.accepted_qty} / {reconciliation.output_reconciliation.qc_breakdown.uninspected_qty} / {reconciliation.output_reconciliation.qc_breakdown.hold_rework_qty} / {reconciliation.output_reconciliation.qc_breakdown.rejected_qty}</td></tr>
                                            <tr><td>Warehouse Thans Remaining</td><td>{reconciliation.output_reconciliation.warehouse_thans.remaining_qty} {reconciliation.unit}</td></tr>
                                            <tr><td>Warehouse Thans Sold / Deducted</td><td>{reconciliation.output_reconciliation.warehouse_thans.sold_or_deducted_qty} {reconciliation.unit}</td></tr>
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        </div>
                    )}
                </>
            )}
        </div>
    )
}
