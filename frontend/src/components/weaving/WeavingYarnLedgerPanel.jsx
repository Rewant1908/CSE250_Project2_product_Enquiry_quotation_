import React, { useState } from 'react'
import API from '../../api'
import { StatusPill } from './WeavingOverviewPanel'

export default function WeavingYarnLedgerPanel({
    yarnLots,
    orders,
    beams,
    movements,
    isApprover,
    onRefresh,
    onNotify,
}) {
    const [mode, setMode] = useState('issue')
    const [form, setForm] = useState({
        yarn_lot_id: '',
        production_order_id: '',
        beam_id: '',
        quantity: '',
        reason: '',
        allow_quarantine_override: false,
    })
    const [traceLotId, setTraceLotId] = useState('')
    const [traceData, setTraceData] = useState(null)

    const selectedLot = yarnLots.find((l) => String(l.yarn_lot_id) === String(form.yarn_lot_id))

    const handleSubmit = async (e) => {
        e.preventDefault()
        try {
            const idempotency_key = `ui-${mode}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
            if (mode === 'issue') {
                await API.post('/weaving/yarn/issue', {
                    yarn_lot_id: Number(form.yarn_lot_id),
                    production_order_id: form.production_order_id ? Number(form.production_order_id) : null,
                    beam_id: form.beam_id ? Number(form.beam_id) : null,
                    quantity: Number(form.quantity),
                    unit: selectedLot?.unit,
                    reason: form.reason || undefined,
                    allow_quarantine_override: form.allow_quarantine_override,
                    idempotency_key,
                })
                onNotify('success', 'Yarn issued to production')
            } else if (mode === 'return') {
                await API.post('/weaving/yarn/return', {
                    yarn_lot_id: Number(form.yarn_lot_id),
                    production_order_id: form.production_order_id ? Number(form.production_order_id) : null,
                    beam_id: form.beam_id ? Number(form.beam_id) : null,
                    quantity: Number(form.quantity),
                    unit: selectedLot?.unit,
                    reason: form.reason || undefined,
                    idempotency_key,
                })
                onNotify('success', 'Unused yarn returned to store')
            } else {
                await API.post('/weaving/yarn/adjust', {
                    yarn_lot_id: Number(form.yarn_lot_id),
                    production_order_id: form.production_order_id ? Number(form.production_order_id) : null,
                    quantity_delta: Number(form.quantity),
                    reason: form.reason,
                    idempotency_key,
                })
                onNotify('success', 'Authorized yarn adjustment posted')
            }
            setForm({ ...form, quantity: '', reason: '', allow_quarantine_override: false })
            await onRefresh()
        } catch (err) {
            onNotify('error', err?.response?.data?.error || err.message || 'Yarn transaction failed')
        }
    }

    const loadTraceability = async (lotId) => {
        setTraceLotId(lotId)
        if (!lotId) { setTraceData(null); return }
        try {
            const res = await API.get(`/weaving/yarn-lots/${lotId}/traceability`)
            setTraceData(res.data)
        } catch (err) {
            onNotify('error', err?.response?.data?.error || 'Failed to load lot traceability')
        }
    }

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div className="card" style={{ margin: 0 }}>
                <div style={{ display: 'flex', gap: '8px', marginBottom: '12px', flexWrap: 'wrap' }}>
                    <button type="button" className={`btn ${mode === 'issue' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setMode('issue')}>Issue Yarn</button>
                    <button type="button" className={`btn ${mode === 'return' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setMode('return')}>Return Yarn</button>
                    {isApprover && (
                        <button type="button" className={`btn ${mode === 'adjust' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setMode('adjust')}>Stock Adjustment</button>
                    )}
                </div>

                <form onSubmit={handleSubmit} className="form-grid">
                    <select className="input" value={form.yarn_lot_id} onChange={(e) => setForm({ ...form, yarn_lot_id: e.target.value })} required>
                        <option value="">Select Yarn Lot *</option>
                        {yarnLots.map((yl) => (
                            <option key={yl.yarn_lot_id} value={yl.yarn_lot_id}>
                                {yl.lot_code} · {yl.spec_code} ({Number(yl.available_qty).toFixed(2)} {yl.unit} [{yl.quality_status}])
                            </option>
                        ))}
                    </select>
                    <select className="input" value={form.production_order_id} onChange={(e) => setForm({ ...form, production_order_id: e.target.value })}>
                        <option value="">Production Order {mode !== 'adjust' ? '*' : '(optional)'}</option>
                        {orders.filter((o) => !['draft', 'cancelled'].includes(o.status)).map((o) => (
                            <option key={o.production_order_id} value={o.production_order_id}>
                                {o.order_number} · {o.construction_code} ({o.status})
                            </option>
                        ))}
                    </select>
                    <select className="input" value={form.beam_id} onChange={(e) => setForm({ ...form, beam_id: e.target.value })}>
                        <option value="">Beam (optional)</option>
                        {beams.map((b) => (
                            <option key={b.beam_id} value={b.beam_id}>{b.beam_code} ({b.status})</option>
                        ))}
                    </select>
                    <input
                        className="input"
                        type="number"
                        step="0.001"
                        placeholder={mode === 'adjust' ? 'Signed Delta (+/- kg) *' : `Qty (${selectedLot?.unit || 'unit'}) *`}
                        value={form.quantity}
                        onChange={(e) => setForm({ ...form, quantity: e.target.value })}
                        required
                    />
                    <input
                        className="input"
                        placeholder={mode === 'adjust' ? 'Audit reason *' : 'Reason / Reference note'}
                        value={form.reason}
                        onChange={(e) => setForm({ ...form, reason: e.target.value })}
                        required={mode === 'adjust'}
                    />
                    {mode === 'issue' && isApprover && selectedLot?.quality_status === 'quarantine' && (
                        <label style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                            <input
                                type="checkbox"
                                checked={form.allow_quarantine_override}
                                onChange={(e) => setForm({ ...form, allow_quarantine_override: e.target.checked })}
                            />
                            <span>Quarantine Override</span>
                        </label>
                    )}
                    <button className="btn btn-primary" type="submit">
                        {mode === 'issue' ? 'Post Yarn Issue' : mode === 'return' ? 'Post Yarn Return' : 'Post Adjustment'}
                    </button>
                </form>
            </div>

            <div className="card" style={{ margin: 0 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                    <h3 style={{ margin: 0 }}>Bidirectional Lot Traceability</h3>
                    <select className="input" style={{ maxWidth: '320px' }} value={traceLotId} onChange={(e) => loadTraceability(e.target.value)}>
                        <option value="">Inspect Traceability for Lot…</option>
                        {yarnLots.map((yl) => <option key={yl.yarn_lot_id} value={yl.yarn_lot_id}>{yl.lot_code} ({yl.spec_code})</option>)}
                    </select>
                </div>
                {traceData && (
                    <div style={{ marginTop: '12px', fontSize: '0.88rem' }}>
                        <p>
                            <strong>Lot {traceData.lot.lot_code}</strong> ({traceData.lot.yarn_name}) — Received {traceData.lot.received_qty} {traceData.lot.unit}, Available {traceData.lot.available_qty} {traceData.lot.unit}.
                            {traceData.lot.supplier_name ? ` Supplier: ${traceData.lot.supplier_name}.` : ''}
                            {traceData.lot.po_number ? ` PO: ${traceData.lot.po_number}.` : ''}
                        </p>
                        <p>
                            <strong>Orders Supplied:</strong>{' '}
                            {traceData.production_orders.length === 0 ? 'None yet' : traceData.production_orders.map((o) => `${o.order_number} (${o.status})`).join(', ')}
                        </p>
                        <p>
                            <strong>Downstream Grey Rolls:</strong>{' '}
                            {traceData.downstream_grey_rolls.length === 0 ? 'None yet' : traceData.downstream_grey_rolls.map((r) => `${r.roll_code} [${r.inspection_status}]`).join(', ')}
                        </p>
                    </div>
                )}
            </div>

            <div className="card" style={{ margin: 0 }}>
                <h3 style={{ marginTop: 0 }}>Yarn Stock Movement Ledger ({movements.length})</h3>
                <div style={{ overflowX: 'auto' }}>
                    <table className="detail-table">
                        <thead>
                            <tr><th>Time</th><th>Type</th><th>Lot</th><th>Order / Beam</th><th>Qty</th><th>Actor</th><th>Reason</th></tr>
                        </thead>
                        <tbody>
                            {movements.map((m) => (
                                <tr key={m.movement_id}>
                                    <td>{String(m.created_at || '').slice(0, 16).replace('T', ' ')}</td>
                                    <td><StatusPill value={m.movement_type} /></td>
                                    <td><strong>{m.lot_code}</strong> ({m.spec_code})</td>
                                    <td>{m.order_number || '—'}{m.beam_code ? ` / ${m.beam_code}` : ''}</td>
                                    <td>{Number(m.quantity).toFixed(3)} {m.unit}</td>
                                    <td>{m.actor_username || 'system'}</td>
                                    <td>{m.reason || '—'}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    )
}
