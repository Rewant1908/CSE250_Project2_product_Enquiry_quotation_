import { useCallback, useEffect, useRef, useState } from 'react'
import API from '../../api'
import { useLiveSync } from '../../utils/portalSync'
import { StatusPill } from '../weaving/WeavingOverviewPanel'
import ProcessLotDetail from './ProcessLotDetail'
import Field from './Field'
import { errorText, metres, newKey } from './format'

const EMPTY = {
    execution: 'in_house', supplier_id: '', challan_no: '', job_rate: '', job_rate_basis: 'received', machine: '',
    target_color: '', target_design: '', expected_loss_pct: '', target_selling_price: '', due_date: '', notes: '',
}

function IssueForm({ process, onDone, onCancel }) {
    const [form, setForm] = useState(EMPTY)
    const [rolls, setRolls] = useState([])
    const [workers, setWorkers] = useState([])
    const [picked, setPicked] = useState({})
    const [search, setSearch] = useState('')
    const [error, setError] = useState('')
    const [saving, setSaving] = useState(false)
    const key = useRef(newKey())

    useEffect(() => {
        Promise.all([API.get('/processing/issuable-rolls'), API.get('/processing/job-workers')])
            .then(([r, w]) => { setRolls(r.data.rows); setWorkers(w.data.rows) })
            .catch((err) => setError(errorText(err)))
    }, [])

    const set = (name) => (e) => setForm({ ...form, [name]: e.target.value })
    const jobWork = form.execution === 'job_work'
    const pickedFabric = rolls.find((r) => picked[r.than_id] !== undefined)?.fabric_type
    const term = search.trim().toLowerCase()
    const visible = rolls.filter((r) =>
        picked[r.than_id] !== undefined ||
        ((!pickedFabric || r.fabric_type === pickedFabric) &&
            (!term || `${r.than_code} ${r.fabric_type} ${r.color || ''}`.toLowerCase().includes(term))))
    const total = Object.values(picked).reduce((s, m) => s + Number(m || 0), 0)

    const toggle = (roll) => {
        const next = { ...picked }
        if (next[roll.than_id] === undefined) next[roll.than_id] = String(roll.remaining_stock)
        else delete next[roll.than_id]
        setPicked(next)
    }

    const submit = async (e) => {
        e.preventDefault()
        setSaving(true)
        setError('')
        try {
            const res = await API.post('/processing/lots', {
                ...form,
                process_type: process.code,
                job_rate: form.job_rate || 0,
                expected_loss_pct: form.expected_loss_pct || 0,
                idempotency_key: key.current,
                inputs: Object.entries(picked).map(([than_id, m]) => ({ than_id: Number(than_id), meters: Number(m) })),
            })
            onDone(res.data)
        } catch (err) {
            setError(errorText(err))
            setSaving(false)
        }
    }

    return (
        <form className="card" onSubmit={submit}>
            <h3>Issue fabric to {process.name.toLowerCase()}</h3>
            <div className="mfg-form">
                <Field label="Done by">
                    <select className="input" value={form.execution} onChange={set('execution')}>
                        <option value="in_house">In-house</option>
                        <option value="job_work">Job worker</option>
                    </select>
                </Field>
                {jobWork ? (
                    <>
                        <Field label="Job worker">
                            <select className="input" value={form.supplier_id} onChange={set('supplier_id')} required>
                                <option value="">Select…</option>
                                {workers.map((w) => <option key={w.supplier_id} value={w.supplier_id}>{w.supplier_name}</option>)}
                            </select>
                        </Field>
                        <Field label="Outward challan no."><input className="input" value={form.challan_no} onChange={set('challan_no')} /></Field>
                        <Field label="Job rate per metre"><input className="input" type="number" min="0" step="0.01" value={form.job_rate} onChange={set('job_rate')} /></Field>
                        <Field label="Rate charged on">
                            <select className="input" value={form.job_rate_basis} onChange={set('job_rate_basis')}>
                                <option value="received">Metres received</option>
                                <option value="issued">Metres issued</option>
                            </select>
                        </Field>
                    </>
                ) : (
                    <Field label="Machine"><input className="input" value={form.machine} onChange={set('machine')} /></Field>
                )}
                <Field label={process.requires === 'color' ? 'Shade' : 'Shade (if it changes)'}>
                    <input className="input" value={form.target_color} onChange={set('target_color')} required={process.requires === 'color'} />
                </Field>
                <Field label={process.requires === 'design' ? 'Design' : 'Design (if it changes)'}>
                    <input className="input" value={form.target_design} onChange={set('target_design')} required={process.requires === 'design'} />
                </Field>
                <Field label="Expected loss %"><input className="input" type="number" min="0" max="99" step="0.01" value={form.expected_loss_pct} onChange={set('expected_loss_pct')} /></Field>
                <Field label="Selling price per metre"><input className="input" type="number" min="0" step="0.01" value={form.target_selling_price} onChange={set('target_selling_price')} required /></Field>
                <Field label="Due back"><input className="input" type="date" value={form.due_date} onChange={set('due_date')} /></Field>
            </div>

            <div className="mfg-row">
                <h4>Rolls {total > 0 && `· ${metres(total)} selected`}</h4>
                <input className="input mfg-search" type="search" aria-label="Search rolls" placeholder="Search roll, fabric or colour" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <div className="mfg-table mfg-rolls">
                <table>
                    <thead><tr><th></th><th>Roll</th><th>Fabric</th><th>Colour</th><th>In stock</th><th>Issue (m)</th></tr></thead>
                    <tbody>
                        {visible.map((r) => {
                            const on = picked[r.than_id] !== undefined
                            return (
                                <tr key={r.than_id}>
                                    <td><input type="checkbox" checked={on} onChange={() => toggle(r)} aria-label={`Select ${r.than_code}`} /></td>
                                    <td>{r.than_code}</td>
                                    <td>{r.fabric_type}</td>
                                    <td>{r.color || '—'}</td>
                                    <td>{metres(r.remaining_stock)}</td>
                                    <td>{on && (
                                        <input className="input" type="number" min="0.01" max={r.remaining_stock} step="0.01" required aria-label={`Metres from ${r.than_code}`}
                                            value={picked[r.than_id]} onChange={(e) => setPicked({ ...picked, [r.than_id]: e.target.value })} />
                                    )}</td>
                                </tr>
                            )
                        })}
                        {visible.length === 0 && <tr><td colSpan="6">No available rolls match.</td></tr>}
                    </tbody>
                </table>
            </div>
            {error && <p className="mfg-error" role="alert">{error}</p>}
            <div className="mfg-actions">
                <button className="btn btn-primary" type="submit" disabled={saving || total <= 0}>{saving ? 'Issuing…' : 'Issue fabric'}</button>
                <button className="btn btn-secondary" type="button" onClick={onCancel}>Cancel</button>
            </div>
        </form>
    )
}

export default function ProcessLots({ process, user }) {
    const [lots, setLots] = useState(null)
    const [detail, setDetail] = useState(null)
    const [issuing, setIssuing] = useState(false)
    const [error, setError] = useState('')
    const openId = detail?.lot.lot_id

    const load = useCallback(async () => {
        try {
            const [list, open] = await Promise.all([
                API.get('/processing/lots', { params: { process_type: process.code } }),
                openId ? API.get(`/processing/lots/${openId}`) : null,
            ])
            setLots(list.data.rows)
            if (open) setDetail((d) => (d?.lot.lot_id === openId ? open.data : d))
            setError('')
        } catch (err) {
            setError(errorText(err))
        }
    }, [process.code, openId])
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is only set after the request resolves
    useEffect(() => { load() }, [load])
    useLiveSync(load)

    const open = async (id) => {
        try {
            setDetail((await API.get(`/processing/lots/${id}`)).data)
        } catch (err) {
            setError(errorText(err))
        }
    }

    if (issuing) {
        return <IssueForm process={process} onCancel={() => setIssuing(false)} onDone={(d) => { setIssuing(false); setDetail(d) }} />
    }
    if (detail) {
        return <ProcessLotDetail detail={detail} user={user} onChange={setDetail} onBack={() => setDetail(null)} />
    }
    return (
        <section className="card">
            <div className="mfg-row">
                <h3>{process.name} lots</h3>
                <button type="button" className="btn btn-primary" onClick={() => setIssuing(true)}>Issue fabric</button>
            </div>
            {error && <p className="mfg-error" role="alert">{error}</p>}
            {lots?.length === 0 && <p className="mfg-hint">No {process.name.toLowerCase()} lots yet. Issue fabric to start one.</p>}
            {lots?.length > 0 && (
                <div className="mfg-table">
                    <table>
                        <thead><tr><th>Lot</th><th>Where</th><th>Shade / design</th><th>Issued</th><th>Received</th><th>Due</th><th>Days</th><th>Status</th></tr></thead>
                        <tbody>
                            {lots.map((l) => (
                                <tr key={l.lot_id}>
                                    <td><button type="button" className="mfg-link" onClick={() => open(l.lot_id)}>{l.lot_number}</button></td>
                                    <td>{l.job_worker || l.machine || 'In-house'}</td>
                                    <td>{[l.target_color, l.target_design].filter(Boolean).join(' / ') || '—'}</td>
                                    <td>{metres(l.net_input_meters)}</td>
                                    <td>{metres(l.received_meters)}</td>
                                    <td className={l.is_overdue ? 'mfg-late' : ''}>{l.due_date || '—'}{l.is_overdue && ' (overdue)'}</td>
                                    <td>{l.days_out}</td>
                                    <td><StatusPill value={l.status} /></td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </section>
    )
}
