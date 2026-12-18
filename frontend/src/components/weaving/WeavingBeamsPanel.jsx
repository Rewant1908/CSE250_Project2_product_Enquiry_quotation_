import React, { useState } from 'react'
import API from '../../api'
import { StatusPill } from './WeavingOverviewPanel'

export default function WeavingBeamsPanel({
    beams,
    orders,
    looms,
    yarnLots,
    onRefresh,
    onNotify,
}) {
    const [beamForm, setBeamForm] = useState({
        beam_code: '',
        production_order_id: '',
        loom_id: '',
        warp_yarn_lot_id: '',
        planned_length: '',
        location: 'WARPING_SECTION',
        notes: '',
    })

    const handleCreateBeam = async (e) => {
        e.preventDefault()
        try {
            await API.post('/weaving/beams', {
                ...beamForm,
                production_order_id: beamForm.production_order_id ? Number(beamForm.production_order_id) : null,
                loom_id: beamForm.loom_id ? Number(beamForm.loom_id) : null,
                warp_yarn_lot_id: beamForm.warp_yarn_lot_id ? Number(beamForm.warp_yarn_lot_id) : null,
            })
            onNotify('success', `Beam "${beamForm.beam_code}" prepared`)
            setBeamForm({ ...beamForm, beam_code: '', planned_length: '', notes: '' })
            await onRefresh()
        } catch (err) {
            onNotify('error', err?.response?.data?.error || 'Failed to prepare beam')
        }
    }

    const handleBeamStatus = async (beamId, status, extra = {}) => {
        try {
            await API.post(`/weaving/beams/${beamId}/assign`, { status, ...extra })
            onNotify('success', `Beam updated to "${status}"`)
            await onRefresh()
        } catch (err) {
            onNotify('error', err?.response?.data?.error || 'Beam update rejected')
        }
    }

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div className="card" style={{ margin: 0 }}>
                <h3 style={{ marginTop: 0 }}>Prepare Warp Beam</h3>
                <form onSubmit={handleCreateBeam} className="form-grid">
                    <input className="input" placeholder="Beam Code (e.g. BM-2026-01) *" value={beamForm.beam_code} onChange={(e) => setBeamForm({ ...beamForm, beam_code: e.target.value })} required />
                    <select className="input" value={beamForm.production_order_id} onChange={(e) => setBeamForm({ ...beamForm, production_order_id: e.target.value })}>
                        <option value="">Link Production Order</option>
                        {orders.filter((o) => !['completed', 'cancelled'].includes(o.status)).map((o) => (
                            <option key={o.production_order_id} value={o.production_order_id}>{o.order_number} ({o.construction_code})</option>
                        ))}
                    </select>
                    <select className="input" value={beamForm.warp_yarn_lot_id} onChange={(e) => setBeamForm({ ...beamForm, warp_yarn_lot_id: e.target.value })}>
                        <option value="">Source Warp Yarn Lot</option>
                        {yarnLots.filter((l) => l.quality_status === 'approved').map((yl) => (
                            <option key={yl.yarn_lot_id} value={yl.yarn_lot_id}>{yl.lot_code} ({yl.spec_code})</option>
                        ))}
                    </select>
                    <select className="input" value={beamForm.loom_id} onChange={(e) => setBeamForm({ ...beamForm, loom_id: e.target.value })}>
                        <option value="">Target Loom (optional)</option>
                        {looms.filter((l) => l.status === 'active').map((l) => (
                            <option key={l.loom_id} value={l.loom_id}>{l.loom_code}</option>
                        ))}
                    </select>
                    <input className="input" type="number" step="0.01" min="0" placeholder="Planned Beam Length (m)" value={beamForm.planned_length} onChange={(e) => setBeamForm({ ...beamForm, planned_length: e.target.value })} />
                    <input className="input" placeholder="Beam Location" value={beamForm.location} onChange={(e) => setBeamForm({ ...beamForm, location: e.target.value })} />
                    <button className="btn btn-primary" type="submit">Prepare Beam</button>
                </form>
            </div>

            <div className="card" style={{ margin: 0 }}>
                <h3 style={{ marginTop: 0 }}>Warp Beams Register ({beams.length})</h3>
                <div style={{ overflowX: 'auto' }}>
                    <table className="detail-table">
                        <thead>
                            <tr><th>Beam Code</th><th>Order</th><th>Loom</th><th>Warp Lot</th><th>Actual / Planned</th><th>Status</th><th>Lifecycle Action</th></tr>
                        </thead>
                        <tbody>
                            {beams.map((b) => (
                                <tr key={b.beam_id}>
                                    <td><strong>{b.beam_code}</strong></td>
                                    <td>{b.order_number || 'Unlinked'}</td>
                                    <td>
                                        <select
                                            className="input"
                                            value={b.loom_id || ''}
                                            onChange={(e) => handleBeamStatus(b.beam_id, 'assigned', { loom_id: Number(e.target.value) })}
                                            disabled={['completed', 'scrapped', 'returned'].includes(b.status)}
                                        >
                                            <option value="">Select Loom…</option>
                                            {looms.filter((l) => l.status === 'active').map((l) => (
                                                <option key={l.loom_id} value={l.loom_id}>{l.loom_code}</option>
                                            ))}
                                        </select>
                                    </td>
                                    <td>{b.warp_lot_code || '—'} ({Number(b.warp_qty_consumed || 0).toFixed(1)} used)</td>
                                    <td>{Number(b.actual_length).toFixed(1)} / {Number(b.planned_length).toFixed(1)}</td>
                                    <td><StatusPill value={b.status} /></td>
                                    <td>
                                        <select
                                            className="input"
                                            value={b.status}
                                            onChange={(e) => handleBeamStatus(b.beam_id, e.target.value)}
                                        >
                                            <option value="prepared">prepared</option>
                                            <option value="assigned">assigned</option>
                                            <option value="in_use">in_use</option>
                                            <option value="completed">completed</option>
                                            <option value="returned">returned</option>
                                            <option value="scrapped">scrapped</option>
                                        </select>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    )
}
