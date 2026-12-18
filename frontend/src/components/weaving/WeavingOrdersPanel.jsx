import React, { useState, useEffect, useCallback } from 'react'
import API from '../../api'
import { StatusPill } from './WeavingOverviewPanel'

export default function WeavingOrdersPanel({
    orders,
    constructions,
    looms,
    beams,
    salesOrders = [],
    customers = [],
    selectedOrderId,
    setSelectedOrderId,
    isApprover,
    onRefresh,
    onNotify,
}) {
    const [detail, setDetail] = useState(null)
    const [loadingDetail, setLoadingDetail] = useState(false)
    const [createForm, setCreateForm] = useState({
        construction_id: '',
        sales_order_id: '',
        customer_id: '',
        planned_qty: '500',
        due_date: '',
        priority: 'normal',
        loom_id: '',
        target_selling_price: '',
        notes: '',
    })
    const [shiftForm, setShiftForm] = useState({
        loom_id: '',
        beam_id: '',
        report_date: new Date().toISOString().slice(0, 10),
        shift_name: 'A',
        operator_name: '',
        produced_qty: '',
        warp_consumed_qty: '0',
        weft_consumed_qty: '0',
        waste_qty: '0',
        downtime_minutes: '0',
        downtime_reason: '',
        entry_type: 'production',
        corrects_entry_id: '',
        notes: '',
    })

    const loadOrderDetail = useCallback(async (id) => {
        if (!id) { setDetail(null); return }
        setLoadingDetail(true)
        try {
            const res = await API.get(`/weaving/orders/${id}`)
            setDetail(res.data)
            setShiftForm((prev) => ({
                ...prev,
                loom_id: res.data?.order?.loom_id ? String(res.data.order.loom_id) : prev.loom_id,
            }))
        } catch (err) {
            onNotify('error', err?.response?.data?.error || 'Failed to load order details')
        } finally {
            setLoadingDetail(false)
        }
    }, [onNotify])

    useEffect(() => {
        if (!selectedOrderId) return
        let active = true
        API.get(`/weaving/orders/${selectedOrderId}`)
            .then((res) => {
                if (!active) return
                setDetail(res.data)
                setShiftForm((prev) => ({
                    ...prev,
                    loom_id: res.data?.order?.loom_id ? String(res.data.order.loom_id) : prev.loom_id,
                }))
            })
            .catch((err) => {
                if (active) onNotify('error', err?.response?.data?.error || 'Failed to load order details')
            })
        return () => { active = false }
    }, [selectedOrderId, onNotify])

    const selectedConstruction = constructions.find((c) => String(c.construction_id) === String(createForm.construction_id))
    const estFactor = selectedConstruction ? 1 + Number(selectedConstruction.shrinkage_allowance_pct || 0) / 100 : 1
    const estWarp = selectedConstruction && createForm.planned_qty
        ? (Number(createForm.planned_qty) * Number(selectedConstruction.warp_qty_per_output) * estFactor).toFixed(2)
        : null
    const estWeft = selectedConstruction && createForm.planned_qty
        ? (Number(createForm.planned_qty) * Number(selectedConstruction.weft_qty_per_output) * estFactor).toFixed(2)
        : null

    const handleCreateOrder = async (e) => {
        e.preventDefault()
        try {
            const res = await API.post('/weaving/orders', createForm)
            onNotify('success', `Production order ${res.data.order.order_number} created`)
            setCreateForm({ ...createForm, planned_qty: '500', notes: '' })
            await onRefresh()
            setSelectedOrderId(res.data.order.production_order_id)
        } catch (err) {
            onNotify('error', err?.response?.data?.error || 'Failed to create order')
        }
    }

    const handleTransition = async (targetStatus) => {
        if (!detail?.order) return
        try {
            await API.post(`/weaving/orders/${detail.order.production_order_id}/transition`, { target_status: targetStatus })
            onNotify('success', `Order ${detail.order.order_number} moved to ${targetStatus}`)
            await onRefresh()
            await loadOrderDetail(detail.order.production_order_id)
        } catch (err) {
            onNotify('error', err?.response?.data?.error || 'Transition rejected')
        }
    }

    const handleAssignLoom = async (loomId) => {
        if (!detail?.order || !loomId) return
        try {
            await API.post(`/weaving/orders/${detail.order.production_order_id}/assign-loom`, { loom_id: Number(loomId) })
            onNotify('success', `Loom assigned to ${detail.order.order_number}`)
            await onRefresh()
            await loadOrderDetail(detail.order.production_order_id)
        } catch (err) {
            onNotify('error', err?.response?.data?.error || 'Loom assignment rejected')
        }
    }

    const handleShiftSubmit = async (e) => {
        e.preventDefault()
        if (!detail?.order) return
        try {
            await API.post('/weaving/shifts', {
                ...shiftForm,
                production_order_id: detail.order.production_order_id,
                loom_id: Number(shiftForm.loom_id),
                beam_id: shiftForm.beam_id ? Number(shiftForm.beam_id) : null,
                produced_qty: Number(shiftForm.produced_qty),
                warp_consumed_qty: Number(shiftForm.warp_consumed_qty || 0),
                weft_consumed_qty: Number(shiftForm.weft_consumed_qty || 0),
                waste_qty: Number(shiftForm.waste_qty || 0),
                downtime_minutes: Number(shiftForm.downtime_minutes || 0),
                corrects_entry_id: shiftForm.corrects_entry_id ? Number(shiftForm.corrects_entry_id) : null,
            })
            onNotify('success', 'Shift production entry recorded')
            setShiftForm({ ...shiftForm, produced_qty: '', downtime_minutes: '0', downtime_reason: '', notes: '', entry_type: 'production', corrects_entry_id: '' })
            await onRefresh()
            await loadOrderDetail(detail.order.production_order_id)
        } catch (err) {
            onNotify('error', err?.response?.data?.error || 'Failed to record shift entry')
        }
    }

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div className="card" style={{ margin: 0 }}>
                <h3 style={{ marginTop: 0 }}>Create Weaving Production Order</h3>
                <form onSubmit={handleCreateOrder} className="form-grid">
                    <select className="input" value={createForm.construction_id} onChange={(e) => setCreateForm({ ...createForm, construction_id: e.target.value })} required>
                        <option value="">Select Fabric Construction *</option>
                        {constructions.filter((c) => c.is_active).map((fc) => (
                            <option key={fc.construction_id} value={fc.construction_id}>
                                {fc.construction_code} v{fc.version} — {fc.construction_name} ({fc.output_unit})
                            </option>
                        ))}
                    </select>
                    <input className="input" type="number" step="0.01" min="1" placeholder="Planned Qty *" value={createForm.planned_qty} onChange={(e) => setCreateForm({ ...createForm, planned_qty: e.target.value })} required />
                    <input className="input" type="date" value={createForm.due_date} onChange={(e) => setCreateForm({ ...createForm, due_date: e.target.value })} />
                    <select className="input" value={createForm.priority} onChange={(e) => setCreateForm({ ...createForm, priority: e.target.value })}>
                        <option value="low">low</option>
                        <option value="normal">normal</option>
                        <option value="high">high</option>
                        <option value="urgent">urgent</option>
                    </select>
                    <select className="input" value={createForm.loom_id} onChange={(e) => setCreateForm({ ...createForm, loom_id: e.target.value })}>
                        <option value="">Assign Loom (optional)</option>
                        {looms.filter((l) => l.status === 'active').map((l) => (
                            <option key={l.loom_id} value={l.loom_id}>{l.loom_code} ({l.loom_name})</option>
                        ))}
                    </select>
                    <input className="input" type="number" step="0.01" min="0" placeholder="Target Selling ₹/unit (opt.)" value={createForm.target_selling_price} onChange={(e) => setCreateForm({ ...createForm, target_selling_price: e.target.value })} />
                    {salesOrders.length > 0 && (
                        <select className="input" value={createForm.sales_order_id} onChange={(e) => setCreateForm({ ...createForm, sales_order_id: e.target.value })}>
                            <option value="">Link Sales Order (optional / make-to-stock)</option>
                            {salesOrders.map((so) => <option key={so.order_id} value={so.order_id}>{so.order_number} ({so.customer_name || so.status})</option>)}
                        </select>
                    )}
                    {customers.length > 0 && (
                        <select className="input" value={createForm.customer_id} onChange={(e) => setCreateForm({ ...createForm, customer_id: e.target.value })}>
                            <option value="">Customer Demand (optional)</option>
                            {customers.map((c) => <option key={c.customer_id} value={c.customer_id}>{c.customer_name}</option>)}
                        </select>
                    )}
                    <button className="btn btn-primary" type="submit">Create Draft Order</button>
                </form>
                {estWarp !== null && (
                    <div style={{ marginTop: '8px', fontSize: '0.84rem', opacity: 0.85 }}>
                        <strong>[ESTIMATE] Theoretical Yarn Requirement:</strong>{' '}
                        Warp ≈ {estWarp} {selectedConstruction.warp_unit} ({selectedConstruction.warp_spec_code}) ·
                        Weft ≈ {estWeft} {selectedConstruction.weft_unit} ({selectedConstruction.weft_spec_code})
                    </div>
                )}
            </div>

            <div className="card" style={{ margin: 0 }}>
                <h3 style={{ marginTop: 0 }}>Production Orders ({orders.length})</h3>
                <div style={{ overflowX: 'auto' }}>
                    <table className="detail-table">
                        <thead>
                            <tr><th>Order #</th><th>Sort</th><th>Loom</th><th>Status</th><th>Produced / Planned</th><th>Yarn Issued vs [Est.]</th><th>Select</th></tr>
                        </thead>
                        <tbody>
                            {orders.map((o) => (
                                <tr key={o.production_order_id} style={{ background: Number(selectedOrderId) === Number(o.production_order_id) ? 'rgba(99,102,241,0.08)' : undefined }}>
                                    <td><strong>{o.order_number}</strong></td>
                                    <td>{o.construction_code}</td>
                                    <td>{o.loom_code || '—'}</td>
                                    <td><StatusPill value={o.status} /></td>
                                    <td>{Number(o.produced_qty).toFixed(1)} / {Number(o.planned_qty).toFixed(1)} {o.unit}</td>
                                    <td style={{ fontSize: '0.8rem' }}>
                                        W: {Number(o.actual_warp_issued_qty).toFixed(1)} / [{Number(o.planned_warp_qty).toFixed(1)}] ·
                                        F: {Number(o.actual_weft_issued_qty).toFixed(1)} / [{Number(o.planned_weft_qty).toFixed(1)}]
                                    </td>
                                    <td>
                                        <button type="button" className="btn btn-secondary" onClick={() => setSelectedOrderId(o.production_order_id)}>
                                            Inspect / Report
                                        </button>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>

            {loadingDetail && <div className="card"><p>Loading order details…</p></div>}

            {detail?.order && (
                <div className="card" style={{ margin: 0 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '12px' }}>
                        <div>
                            <h3 style={{ margin: 0 }}>{detail.order.order_number} — {detail.order.construction_name}</h3>
                            <p style={{ margin: '4px 0', fontSize: '0.86rem' }}>
                                Status: <StatusPill value={detail.order.status} /> · Loom: <strong>{detail.order.loom_code || 'Unassigned'}</strong> ·
                                Remaining: <strong>{detail.order.remaining_qty} {detail.order.unit}</strong>
                            </p>
                        </div>
                        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                            <select
                                className="input"
                                style={{ width: 'auto' }}
                                value={detail.order.loom_id || ''}
                                onChange={(e) => handleAssignLoom(e.target.value)}
                            >
                                <option value="">Reassign Loom…</option>
                                {looms.filter((l) => l.status === 'active').map((l) => (
                                    <option key={l.loom_id} value={l.loom_id}>{l.loom_code} ({l.loom_name})</option>
                                ))}
                            </select>
                            {(detail.allowed_transitions || []).map((t) => (
                                <button
                                    key={t}
                                    type="button"
                                    className={t === 'cancelled' ? 'btn btn-decline' : 'btn btn-accept'}
                                    onClick={() => handleTransition(t)}
                                >
                                    Mark {t.replace(/_/g, ' ')}
                                </button>
                            ))}
                        </div>
                    </div>

                    <hr style={{ margin: '14px 0', opacity: 0.2 }} />
                    <h4 style={{ marginTop: 0 }}>Shift Production Entry (Mobile-Fast)</h4>
                    <form onSubmit={handleShiftSubmit} className="form-grid">
                        <select className="input" value={shiftForm.loom_id} onChange={(e) => setShiftForm({ ...shiftForm, loom_id: e.target.value })} required>
                            <option value="">Select Loom *</option>
                            {looms.map((l) => <option key={l.loom_id} value={l.loom_id}>{l.loom_code} ({l.status})</option>)}
                        </select>
                        <select className="input" value={shiftForm.beam_id} onChange={(e) => setShiftForm({ ...shiftForm, beam_id: e.target.value })}>
                            <option value="">Beam (optional)</option>
                            {beams.filter((b) => !b.production_order_id || Number(b.production_order_id) === Number(detail.order.production_order_id)).map((b) => (
                                <option key={b.beam_id} value={b.beam_id}>{b.beam_code} ({b.status})</option>
                            ))}
                        </select>
                        <input className="input" type="date" value={shiftForm.report_date} onChange={(e) => setShiftForm({ ...shiftForm, report_date: e.target.value })} required />
                        <select className="input" value={shiftForm.shift_name} onChange={(e) => setShiftForm({ ...shiftForm, shift_name: e.target.value })}>
                            <option value="A">Shift A</option>
                            <option value="B">Shift B</option>
                            <option value="C">Shift C</option>
                            <option value="DAY">DAY</option>
                            <option value="NIGHT">NIGHT</option>
                        </select>
                        <input className="input" placeholder="Operator Name *" value={shiftForm.operator_name} onChange={(e) => setShiftForm({ ...shiftForm, operator_name: e.target.value })} required />
                        <input className="input" type="number" step="0.01" placeholder={`Produced (${detail.order.unit}) *`} value={shiftForm.produced_qty} onChange={(e) => setShiftForm({ ...shiftForm, produced_qty: e.target.value })} required />
                        <input className="input" type="number" step="0.001" min="0" placeholder="Warp Consumed (opt.)" value={shiftForm.warp_consumed_qty} onChange={(e) => setShiftForm({ ...shiftForm, warp_consumed_qty: e.target.value })} />
                        <input className="input" type="number" step="0.001" min="0" placeholder="Weft Consumed (opt.)" value={shiftForm.weft_consumed_qty} onChange={(e) => setShiftForm({ ...shiftForm, weft_consumed_qty: e.target.value })} />
                        <input className="input" type="number" step="0.001" min="0" placeholder="Waste Qty" value={shiftForm.waste_qty} onChange={(e) => setShiftForm({ ...shiftForm, waste_qty: e.target.value })} />
                        <input className="input" type="number" min="0" max="1440" placeholder="Downtime (mins)" value={shiftForm.downtime_minutes} onChange={(e) => setShiftForm({ ...shiftForm, downtime_minutes: e.target.value })} />
                        <input className="input" placeholder="Downtime Reason" value={shiftForm.downtime_reason} onChange={(e) => setShiftForm({ ...shiftForm, downtime_reason: e.target.value })} />
                        {isApprover && detail.shift_entries?.length > 0 && (
                            <>
                                <select className="input" value={shiftForm.entry_type} onChange={(e) => setShiftForm({ ...shiftForm, entry_type: e.target.value })}>
                                    <option value="production">Normal Shift Entry</option>
                                    <option value="correction">Audit Correction Entry</option>
                                </select>
                                {shiftForm.entry_type === 'correction' && (
                                    <select className="input" value={shiftForm.corrects_entry_id} onChange={(e) => setShiftForm({ ...shiftForm, corrects_entry_id: e.target.value })} required>
                                        <option value="">Corrects Entry *</option>
                                        {detail.shift_entries.map((se) => (
                                            <option key={se.shift_entry_id} value={se.shift_entry_id}>
                                                #{se.shift_entry_id} ({se.report_date} Shift {se.shift_name}: {se.produced_qty} {se.unit})
                                            </option>
                                        ))}
                                    </select>
                                )}
                            </>
                        )}
                        <button className="btn btn-primary" type="submit">Post Shift Report</button>
                    </form>

                    <h4 style={{ marginTop: '16px' }}>Shift History ({detail.shift_entries?.length || 0})</h4>
                    {detail.shift_entries?.length ? (
                        <table className="detail-table">
                            <thead><tr><th>ID</th><th>Date / Shift</th><th>Type</th><th>Loom</th><th>Operator</th><th>Produced</th><th>Waste</th><th>Downtime</th></tr></thead>
                            <tbody>
                                {detail.shift_entries.map((se) => (
                                    <tr key={se.shift_entry_id}>
                                        <td>#{se.shift_entry_id}</td>
                                        <td>{se.report_date} · {se.shift_name}</td>
                                        <td><StatusPill value={se.entry_type} />{se.corrects_entry_id ? ` → #${se.corrects_entry_id}` : ''}</td>
                                        <td>{se.loom_code}</td>
                                        <td>{se.operator_name}</td>
                                        <td><strong>{se.produced_qty} {se.unit}</strong></td>
                                        <td>{se.waste_qty}</td>
                                        <td>{se.downtime_minutes}m {se.downtime_reason ? `(${se.downtime_reason})` : ''}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    ) : <p style={{ opacity: 0.7 }}>No shift entries recorded yet.</p>}
                </div>
            )}
        </div>
    )
}
