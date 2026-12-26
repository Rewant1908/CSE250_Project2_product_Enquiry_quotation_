import React, { useState } from 'react'
import API from '../../api'
import { StatusPill } from './WeavingOverviewPanel'

export default function WeavingRollsQcPanel({
    rolls,
    orders,
    beams,
    defectCodes,
    qualityAnalytics = null,
    onRefresh,
    onNotify,
}) {
    const [rollForm, setRollForm] = useState({
        production_order_id: '',
        beam_id: '',
        roll_code: '',
        measured_length: '',
        weight_kg: '',
        warehouse_location: 'GREY_STORE',
    })
    const orderUnit = orders.find((o) => String(o.production_order_id) === rollForm.production_order_id)?.unit
    const [inspectRollId, setInspectRollId] = useState(null)
    const [rollDetail, setRollDetail] = useState(null)
    const [inspectForm, setInspectForm] = useState({
        inspector_name: '',
        method: 'Visual / Defect Count',
        defect_code: '',
        defect_count: '0',
        grade: 'A',
        disposition: 'accepted',
        notes: '',
    })

    const handleReceiveRoll = async (e) => {
        e.preventDefault()
        try {
            const res = await API.post('/weaving/rolls', {
                ...rollForm,
                production_order_id: Number(rollForm.production_order_id),
                beam_id: rollForm.beam_id ? Number(rollForm.beam_id) : null,
                measured_length: Number(rollForm.measured_length),
                weight_kg: rollForm.weight_kg ? Number(rollForm.weight_kg) : null,
                roll_code: rollForm.roll_code || undefined,
            })
            onNotify('success', `Grey roll ${res.data.roll.roll_code} received`)
            setRollForm({ ...rollForm, roll_code: '', measured_length: '', weight_kg: '' })
            await onRefresh()
        } catch (err) {
            onNotify('error', err?.response?.data?.error || 'Failed to receive grey roll')
        }
    }

    const openInspection = async (rollId) => {
        setInspectRollId(rollId)
        try {
            const res = await API.get(`/weaving/rolls/${rollId}`)
            setRollDetail(res.data)
        } catch (err) {
            onNotify('error', err?.response?.data?.error || 'Failed to load roll inspection detail')
        }
    }

    const handleInspectSubmit = async (e) => {
        e.preventDefault()
        if (!inspectRollId) return
        try {
            const defects = inspectForm.defect_code && Number(inspectForm.defect_count) > 0
                ? [{ defect_code: inspectForm.defect_code, count: Number(inspectForm.defect_count) }]
                : []
            await API.post(`/weaving/rolls/${inspectRollId}/inspect`, {
                inspector_name: inspectForm.inspector_name,
                method: inspectForm.method,
                defects,
                grade: inspectForm.grade,
                disposition: inspectForm.disposition,
                notes: inspectForm.notes,
            })
            onNotify('success', `Inspection saved (${inspectForm.disposition})`)
            await onRefresh()
            await openInspection(inspectRollId)
        } catch (err) {
            onNotify('error', err?.response?.data?.error || 'Inspection failed')
        }
    }

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div className="card" style={{ margin: 0 }}>
                <h3 style={{ marginTop: 0 }}>Receive Grey-Fabric Roll Output</h3>
                <form onSubmit={handleReceiveRoll} className="form-grid">
                    <select className="input" value={rollForm.production_order_id} onChange={(e) => setRollForm({ ...rollForm, production_order_id: e.target.value })} required>
                        <option value="">Select Production Order *</option>
                        {orders.filter((o) => !['draft', 'cancelled'].includes(o.status)).map((o) => (
                            <option key={o.production_order_id} value={o.production_order_id}>{o.order_number} · {o.construction_code}</option>
                        ))}
                    </select>
                    <select className="input" value={rollForm.beam_id} onChange={(e) => setRollForm({ ...rollForm, beam_id: e.target.value })}>
                        <option value="">Beam (optional)</option>
                        {beams.map((b) => <option key={b.beam_id} value={b.beam_id}>{b.beam_code}</option>)}
                    </select>
                    <input className="input" placeholder="Roll Code (auto if blank)" value={rollForm.roll_code} onChange={(e) => setRollForm({ ...rollForm, roll_code: e.target.value })} />
                    <input className="input" type="number" step="0.01" min="0.01" placeholder={`Measured length${orderUnit ? ` in ${orderUnit}s` : ''} *`} value={rollForm.measured_length} onChange={(e) => setRollForm({ ...rollForm, measured_length: e.target.value })} required />
                    <input className="input" type="number" step="0.001" min="0.01" placeholder="Weight kg (optional)" value={rollForm.weight_kg} onChange={(e) => setRollForm({ ...rollForm, weight_kg: e.target.value })} />
                    <input className="input" placeholder="Store Location" value={rollForm.warehouse_location} onChange={(e) => setRollForm({ ...rollForm, warehouse_location: e.target.value })} />
                    <button className="btn btn-primary" type="submit">Receive Grey Roll</button>
                </form>
            </div>

            <div className="card" style={{ margin: 0 }}>
                <h3 style={{ marginTop: 0 }}>Grey-Fabric Rolls &amp; Inventory Sync ({rolls.length})</h3>
                <div style={{ overflowX: 'auto' }}>
                    <table className="detail-table">
                        <thead>
                            <tr><th>Roll Code</th><th>Order</th><th>Sort</th><th>Length / Wt</th><th>QC Status</th><th>Grade</th><th>Synced Than</th><th>Action</th></tr>
                        </thead>
                        <tbody>
                            {rolls.map((r) => (
                                <tr key={r.roll_id}>
                                    <td><strong>{r.roll_code}</strong></td>
                                    <td>{r.order_number}</td>
                                    <td>{r.construction_code}</td>
                                    <td>{Number(r.measured_length).toFixed(2)} {r.unit}{r.weight_kg ? ` / ${r.weight_kg} kg` : ''}</td>
                                    <td><StatusPill value={r.inspection_status} /></td>
                                    <td><strong>{r.grade}</strong></td>
                                    <td>{r.than_code ? `${r.than_code} (${r.than_status})` : <span style={{ opacity: 0.65 }}>Not in sellable stock</span>}</td>
                                    <td>
                                        <button type="button" className="btn btn-secondary" onClick={() => openInspection(r.roll_id)}>
                                            Inspect ({r.inspection_count})
                                        </button>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>

            {rollDetail?.roll && (
                <div className="card" style={{ margin: 0 }}>
                    <h3 style={{ marginTop: 0 }}>Inspect / Re-inspect {rollDetail.roll.roll_code}</h3>
                    <p style={{ fontSize: '0.86rem' }}>
                        Genealogy: Order <strong>{rollDetail.roll.order_number}</strong> · Loom <strong>{rollDetail.roll.loom_code || '—'}</strong> ·
                        Beam <strong>{rollDetail.roll.beam_code || '—'}</strong> · Source Yarn Lots:{' '}
                        <strong>{rollDetail.source_yarn_lots?.map((l) => l.lot_code).join(', ') || 'None issued yet'}</strong>
                    </p>
                    <form onSubmit={handleInspectSubmit} className="form-grid" style={{ marginBottom: '14px' }}>
                        <input className="input" placeholder="Inspector Name *" value={inspectForm.inspector_name} onChange={(e) => setInspectForm({ ...inspectForm, inspector_name: e.target.value })} required />
                        <input className="input" placeholder="Method" value={inspectForm.method} onChange={(e) => setInspectForm({ ...inspectForm, method: e.target.value })} />
                        <select className="input" value={inspectForm.defect_code} onChange={(e) => setInspectForm({ ...inspectForm, defect_code: e.target.value })}>
                            <option value="">Defect Code (if any)</option>
                            {defectCodes.map((d) => <option key={d.defect_id} value={d.defect_code}>{d.defect_code} — {d.defect_name}</option>)}
                        </select>
                        <input className="input" type="number" min="0" placeholder="Defect Count" value={inspectForm.defect_count} onChange={(e) => setInspectForm({ ...inspectForm, defect_count: e.target.value })} />
                        <select className="input" value={inspectForm.grade} onChange={(e) => setInspectForm({ ...inspectForm, grade: e.target.value })}>
                            <option value="A">Grade A</option>
                            <option value="B">Grade B</option>
                            <option value="C">Grade C</option>
                            <option value="Reject">Reject</option>
                        </select>
                        <select className="input" value={inspectForm.disposition} onChange={(e) => setInspectForm({ ...inspectForm, disposition: e.target.value })}>
                            <option value="accepted">Accepted (Sellable)</option>
                            <option value="hold">Hold for Review (Non-sellable)</option>
                            <option value="rework">Rework (Non-sellable)</option>
                            <option value="rejected">Rejected / Scrap</option>
                        </select>
                        <input className="input" placeholder="Inspection Notes" value={inspectForm.notes} onChange={(e) => setInspectForm({ ...inspectForm, notes: e.target.value })} />
                        <button className="btn btn-primary" type="submit">Record Inspection</button>
                    </form>

                    <h4 style={{ margin: '8px 0' }}>Immutable Inspection History ({rollDetail.inspections?.length || 0})</h4>
                    {rollDetail.inspections?.length ? (
                        <table className="detail-table">
                            <thead><tr><th>ID</th><th>Date</th><th>Inspector</th><th>Method</th><th>Defects</th><th>Grade</th><th>Disposition</th><th>Notes</th></tr></thead>
                            <tbody>
                                {rollDetail.inspections.map((i) => (
                                    <tr key={i.inspection_id}>
                                        <td>#{i.inspection_id}</td>
                                        <td>{i.inspection_date}</td>
                                        <td>{i.inspector_name}</td>
                                        <td>{i.method}</td>
                                        <td>{i.total_defects}</td>
                                        <td>{i.grade}</td>
                                        <td><StatusPill value={i.disposition} /></td>
                                        <td>{i.notes || '—'}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    ) : <p style={{ opacity: 0.7 }}>No inspections recorded yet.</p>}
                </div>
            )}

            {qualityAnalytics && (qualityAnalytics.by_loom?.length > 0 || qualityAnalytics.by_order?.length > 0) && (
                <div className="card" style={{ margin: 0 }}>
                    <h3 style={{ marginTop: 0 }}>Defect &amp; Quality Trends</h3>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '16px' }}>
                        <div>
                            <h4 style={{ marginTop: 0 }}>By Loom</h4>
                            <table className="detail-table">
                                <thead><tr><th>Loom</th><th>Inspected Rolls</th><th>Total Defects</th><th>Rejected Rolls</th></tr></thead>
                                <tbody>
                                    {(qualityAnalytics.by_loom || []).map((row) => (
                                        <tr key={row.loom_code}>
                                            <td><strong>{row.loom_code}</strong></td>
                                            <td>{row.inspected_rolls}</td>
                                            <td>{row.total_defects}</td>
                                            <td>{row.rejected_rolls}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        <div>
                            <h4 style={{ marginTop: 0 }}>By Production Order</h4>
                            <table className="detail-table">
                                <thead><tr><th>Order #</th><th>Accepted</th><th>Hold / Rework</th><th>Rejected</th></tr></thead>
                                <tbody>
                                    {(qualityAnalytics.by_order || []).map((row) => (
                                        <tr key={row.production_order_id}>
                                            <td><strong>{row.order_number}</strong></td>
                                            <td>{Number(row.accepted_qty || 0).toFixed(2)}</td>
                                            <td>{Number(row.hold_rework_qty || 0).toFixed(2)}</td>
                                            <td>{Number(row.rejected_qty || 0).toFixed(2)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>
            )}
        </div>
    )
}
