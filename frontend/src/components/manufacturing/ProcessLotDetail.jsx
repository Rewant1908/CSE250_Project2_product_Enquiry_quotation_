import { useRef, useState } from 'react'
import API from '../../api'
import { StatusPill } from '../weaving/WeavingOverviewPanel'
import Field from './Field'
import { errorText, metres, money, newKey } from './format'

const COST_TYPES = [
    ['dyes_chemicals', 'Dyes & chemicals'], ['labor', 'Labour'], ['power_steam', 'Power & steam'],
    ['freight', 'Freight'], ['overhead', 'Overhead'], ['other', 'Other'],
]
const EMPTY_ROLL = { meters: '', disposition: 'accepted', width_inches: '' }

export default function ProcessLotDetail({ detail, user, onChange, onBack }) {
    const { lot, inputs, outputs, costs, costing } = detail
    const [rolls, setRolls] = useState([EMPTY_ROLL])
    const [documentNo, setDocumentNo] = useState('')
    const [cost, setCost] = useState({ cost_type: 'dyes_chemicals', amount: '', description: '' })
    const [returns, setReturns] = useState({})
    const [lossReason, setLossReason] = useState('')
    const [error, setError] = useState('')
    const [busy, setBusy] = useState(false)
    const receiptKey = useRef(newKey())

    const isOpen = ['in_process', 'partially_received'].includes(lot.status)
    const excessLoss = costing.loss_pct > Number(lot.expected_loss_pct) + 1
    const canApprove = ['owner', 'admin'].includes(user.role)

    const send = async (path, body, after) => {
        setBusy(true)
        setError('')
        try {
            const res = await API.post(`/processing/lots/${lot.lot_id}${path}`, body)
            after?.()
            onChange(res.data)
        } catch (err) {
            setError(errorText(err))
        } finally {
            setBusy(false)
        }
    }
    const setRoll = (i, patch) => setRolls(rolls.map((r, n) => (n === i ? { ...r, ...patch } : r)))

    const receive = (e) => {
        e.preventDefault()
        send('/receipts', { document_no: documentNo, idempotency_key: receiptKey.current, outputs: rolls }, () => {
            setRolls([EMPTY_ROLL])
            setDocumentNo('')
            receiptKey.current = newKey()
        })
    }
    const saveCost = (e) => {
        e.preventDefault()
        send('/costs', cost, () => setCost({ ...cost, amount: '', description: '' }))
    }

    const facts = [
        ['Issued', metres(costing.net_input_meters)],
        ['Received', metres(costing.received_meters)],
        [isOpen ? 'Still pending' : 'Loss', isOpen ? metres(costing.pending_meters) : `${costing.loss_pct ?? 0}%`],
        [costing.cost_is_final ? 'Final cost per metre' : 'Estimated cost per metre', money(costing.cost_per_meter)],
    ]

    return (
        <div className="mfg">
            <section className="card">
                <button type="button" className="mfg-link" onClick={onBack}>← All lots</button>
                <div className="mfg-row">
                    <h3>{lot.lot_number}</h3>
                    <StatusPill value={lot.status} />
                </div>
                <p className="mfg-hint">
                    {[lot.job_worker || lot.machine || 'In-house', lot.target_color, lot.target_design,
                        lot.challan_no && `Challan ${lot.challan_no}`, `Issued ${lot.issue_date}`, lot.due_date && `Due ${lot.due_date}`,
                    ].filter(Boolean).join(' · ')}
                </p>
                <dl className="mfg-facts">{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
                {error && <p className="mfg-error" role="alert">{error}</p>}
            </section>

            <section className="card">
                <h3>Issued rolls</h3>
                <div className="mfg-table"><table>
                    <thead><tr><th>Roll</th><th>Came from</th><th>Issued</th><th>Returned</th><th>Cost / m</th>{isOpen && <th>Return unprocessed (m)</th>}</tr></thead>
                    <tbody>{inputs.map((i) => (
                        <tr key={i.input_id}>
                            <td>{i.than_code}</td>
                            <td>{i.source_lot_number || i.source_grey_roll || 'Purchased stock'}</td>
                            <td>{metres(i.issued_meters)}</td>
                            <td>{metres(i.returned_meters)}</td>
                            <td>{money(i.cost_per_meter)}</td>
                            {isOpen && <td className="mfg-inline">
                                <input className="input" type="number" min="0.01" step="0.01" aria-label={`Metres of ${i.than_code} to return`}
                                    value={returns[i.input_id] || ''} onChange={(e) => setReturns({ ...returns, [i.input_id]: e.target.value })} />
                                <button type="button" className="btn btn-secondary" disabled={busy || !returns[i.input_id]}
                                    onClick={() => send('/returns', { input_id: i.input_id, meters: returns[i.input_id] }, () => setReturns({}))}>Return</button>
                            </td>}
                        </tr>
                    ))}</tbody>
                </table></div>
            </section>

            <section className="card">
                <h3>Received rolls</h3>
                {outputs.length === 0 && <p className="mfg-hint">Nothing received yet.</p>}
                {outputs.length > 0 && <div className="mfg-table"><table>
                    <thead><tr><th>Roll</th><th>Date</th><th>Metres</th><th>Grade</th><th>Quality</th><th>Cost / m</th><th>Price / m</th>{isOpen && <th>Decision</th>}</tr></thead>
                    <tbody>{outputs.map((o) => (
                        <tr key={o.output_id}>
                            <td>{o.than_code}</td><td>{o.receipt_date}</td><td>{metres(o.received_meters)}</td><td>{o.grade}</td>
                            <td><StatusPill value={o.disposition} /></td><td>{money(o.cost_per_meter)}</td><td>{money(o.selling_price)}</td>
                            {isOpen && <td className="mfg-inline">{['accepted', 'hold', 'rejected'].filter((d) => d !== o.disposition).map((d) => (
                                <button key={d} type="button" className="btn btn-secondary" disabled={busy}
                                    onClick={() => send(`/outputs/${o.output_id}/inspect`, { disposition: d })}>
                                    {{ accepted: 'Accept', hold: 'Hold', rejected: 'Reject' }[d]}
                                </button>
                            ))}</td>}
                        </tr>
                    ))}</tbody>
                </table></div>}

                {isOpen && <form onSubmit={receive}>
                    <h4>Receive rolls</h4>
                    {rolls.map((r, i) => (
                        <div className="mfg-form" key={i}>
                            <Field label="Metres"><input className="input" type="number" min="0.01" step="0.01" required value={r.meters} onChange={(e) => setRoll(i, { meters: e.target.value })} /></Field>
                            <Field label="Width (inches)"><input className="input" type="number" min="1" step="0.1" value={r.width_inches} onChange={(e) => setRoll(i, { width_inches: e.target.value })} /></Field>
                            <Field label="Quality">
                                <select className="input" value={r.disposition} onChange={(e) => setRoll(i, { disposition: e.target.value })}>
                                    <option value="accepted">Accept, ready to sell</option>
                                    <option value="hold">Hold for checking</option>
                                    <option value="rejected">Reject</option>
                                </select>
                            </Field>
                            {rolls.length > 1 && <button type="button" className="btn btn-secondary" onClick={() => setRolls(rolls.filter((_, n) => n !== i))}>Remove</button>}
                        </div>
                    ))}
                    <div className="mfg-form">
                        <Field label="Delivery challan no."><input className="input" value={documentNo} onChange={(e) => setDocumentNo(e.target.value)} /></Field>
                        <button type="button" className="btn btn-secondary" onClick={() => setRolls([...rolls, EMPTY_ROLL])}>Add another roll</button>
                        <button type="submit" className="btn btn-primary" disabled={busy}>Receive</button>
                    </div>
                </form>}
            </section>

            <section className="card">
                <h3>Cost</h3>
                <dl className="mfg-facts">
                    <div><dt>Fabric</dt><dd>{money(costing.fabric_cost)}</dd></div>
                    <div><dt>Job charge</dt><dd>{money(costing.job_charge)}</dd></div>
                    <div><dt>Other process cost</dt><dd>{money(costing.process_cost)}</dd></div>
                    <div><dt>Total</dt><dd>{money(costing.total_cost)}</dd></div>
                </dl>
                {costs.length > 0 && <ul className="mfg-costs">{costs.map((c) => (
                    <li key={c.cost_entry_id}>{COST_TYPES.find(([k]) => k === c.cost_type)?.[1]}: {money(c.amount)}{c.description && ` (${c.description})`}</li>
                ))}</ul>}
                {isOpen && <form className="mfg-form" onSubmit={saveCost}>
                    <Field label="Cost type">
                        <select className="input" value={cost.cost_type} onChange={(e) => setCost({ ...cost, cost_type: e.target.value })}>
                            {COST_TYPES.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                        </select>
                    </Field>
                    <Field label="Amount"><input className="input" type="number" min="0.01" step="0.01" required value={cost.amount} onChange={(e) => setCost({ ...cost, amount: e.target.value })} /></Field>
                    <Field label="Note"><input className="input" value={cost.description} onChange={(e) => setCost({ ...cost, description: e.target.value })} /></Field>
                    <button type="submit" className="btn btn-secondary" disabled={busy}>Add cost</button>
                </form>}
            </section>

            {isOpen && outputs.length > 0 && <section className="card">
                <h3>Close lot</h3>
                <p className="mfg-hint">
                    Closing records {costing.loss_pct}% loss (allowed {Number(lot.expected_loss_pct)}% plus 1% tolerance) and fixes the final cost of these rolls. It cannot be undone.
                </p>
                {excessLoss && !canApprove && <p className="mfg-error">Loss is above the allowance. An owner or admin must close this lot.</p>}
                <div className="mfg-form">
                    {excessLoss && canApprove && <Field label="Reason for excess loss"><input className="input" value={lossReason} onChange={(e) => setLossReason(e.target.value)} /></Field>}
                    <button type="button" className="btn btn-primary" disabled={busy || (excessLoss && (!canApprove || !lossReason.trim()))}
                        onClick={() => send('/close', { loss_reason: lossReason })}>Close lot</button>
                </div>
            </section>}
            {lot.loss_reason && <p className="mfg-hint">Excess loss reason: {lot.loss_reason}</p>}
        </div>
    )
}
