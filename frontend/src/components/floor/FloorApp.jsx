import { useEffect, useRef, useState } from 'react'
import API from '../../api'
import RollQr from '../ui/RollQr'
import { newKey } from '../manufacturing/format'
import ScanBox from './ScanBox'
import { LANGUAGES, STRINGS } from './strings'
import '../setup/setup.css'
import './floor.css'

const LANG_KEY = 'kt_floor_lang'
const today = () => {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const num = (v) => Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 })
const qualityColor = { good: 'floor-good', hold: 'floor-hold', reject: 'floor-reject' }

/** Runs one request at a time and turns failures into words the person can read. */
function useSend(t) {
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    const send = async (fn) => {
        setBusy(true)
        setError('')
        try {
            return await fn()
        } catch (err) {
            const data = err?.response?.data
            setError(!err?.response ? t.offline : t[data?.code] || `${t.failed} ${data?.error || ''}`)
            return null
        } finally {
            setBusy(false)
        }
    }
    return { busy, error, send }
}

function Done({ t, text, code, onNext }) {
    return (
        <div className="floor-done" role="status">
            <h2>{t.saved}</h2>
            {text && <p>{text}</p>}
            {code && (
                <>
                    <div className="print-area floor-label"><RollQr code={code} size={180} /><strong>{code}</strong></div>
                    <button type="button" className="floor-second" onClick={() => window.print()}>{t.print}</button>
                </>
            )}
            <button type="button" className="floor-big" onClick={onNext}>{t.next}</button>
        </div>
    )
}

function Quality({ t, value, onPick, busy }) {
    return (
        <div className="floor-quality">
            {[['good', 'accepted'], ['hold', 'hold'], ['reject', 'rejected']].map(([key, d]) => (
                <button key={d} type="button" disabled={busy} aria-pressed={value === undefined ? undefined : value === d}
                    className={`${qualityColor[key]} ${value === d ? 'picked' : ''}`} onClick={() => onPick(d)}>{t[key]}</button>
            ))}
        </div>
    )
}

function OrderPicker({ t, orders, onPick }) {
    if (orders.length === 0) return <p>{t.no_work}</p>
    return (
        <>
            <h2>{t.choose_order}</h2>
            {orders.map((o) => (
                <button key={o.production_order_id} type="button" className="floor-row" onClick={() => onPick(o)}>
                    <strong>{o.loom_code || '—'}</strong>
                    <span>{o.construction_name}</span>
                    <span>{o.order_number} · {num(o.produced_qty)} / {num(o.planned_qty)} {t[o.unit]}</span>
                </button>
            ))}
        </>
    )
}

function Weave({ t, orders, reload }) {
    const [order, setOrder] = useState(null)
    const [form, setForm] = useState({ report_date: today(), shift_name: '', produced_qty: '' })
    const [done, setDone] = useState(false)
    const { busy, error, send } = useSend(t)

    if (done) return <Done t={t} text={`${order.loom_code}: ${num(form.produced_qty)} ${t[order.unit]}`} onNext={() => { setDone(false); setOrder(null); setForm({ ...form, produced_qty: '' }) }} />
    if (!order) return <OrderPicker t={t} orders={orders} onPick={setOrder} />
    if (!order.loom_id) return <p className="floor-error">{t.no_loom}</p>
    const save = async (e) => {
        e.preventDefault()
        const res = await send(() => API.post('/weaving/shifts', { ...form, production_order_id: order.production_order_id, loom_id: order.loom_id }))
        if (res) { setDone(true); reload() }
    }
    return (
        <form onSubmit={save}>
            <h2>{order.loom_code} · {order.construction_name}</h2>
            <label><span>{t.date}</span><input type="date" required max={today()} value={form.report_date} onChange={(e) => setForm({ ...form, report_date: e.target.value })} /></label>
            <fieldset className="floor-shifts">
                <legend>{t.shift}</legend>
                {['A', 'B', 'C'].map((s) => (
                    <label key={s}><input type="radio" name="shift" required checked={form.shift_name === s} onChange={() => setForm({ ...form, shift_name: s })} /><span>{s}</span></label>
                ))}
            </fieldset>
            <label><span>{t.made} ({t[order.unit]})</span>
                <input type="number" inputMode="decimal" min="0.01" step="0.01" required value={form.produced_qty} onChange={(e) => setForm({ ...form, produced_qty: e.target.value })} /></label>
            {error && <p className="floor-error" role="alert">{error}</p>}
            <button className="floor-big" disabled={busy}>{busy ? t.saving : t.save}</button>
        </form>
    )
}

function Grey({ t, orders }) {
    const [order, setOrder] = useState(null)
    const [form, setForm] = useState({ measured_length: '', weight_kg: '' })
    const [roll, setRoll] = useState(null)
    // Kept until the server answers, so pressing Save again after a lost connection cannot make two rolls.
    const key = useRef(newKey())
    const { busy, error, send } = useSend(t)

    if (roll) {
        return <Done t={t} code={roll.roll_code} text={`${num(roll.measured_length)} ${t[roll.unit]}`}
            onNext={() => { setRoll(null); setForm({ measured_length: '', weight_kg: '' }) }} />
    }
    if (!order) return <OrderPicker t={t} orders={orders} onPick={setOrder} />
    const save = async (e) => {
        e.preventDefault()
        const res = await send(() => API.post('/weaving/rolls', {
            production_order_id: order.production_order_id, measured_length: Number(form.measured_length),
            weight_kg: form.weight_kg ? Number(form.weight_kg) : null, idempotency_key: key.current,
        }))
        if (res) { key.current = newKey(); setRoll(res.data.roll) }
    }
    return (
        <form onSubmit={save}>
            <h2>{order.loom_code || order.order_number} · {order.construction_name}</h2>
            <label><span>{t.length} ({t[order.unit]})</span>
                <input type="number" inputMode="decimal" min="0.01" step="0.01" required value={form.measured_length} onChange={(e) => setForm({ ...form, measured_length: e.target.value })} /></label>
            <label><span>{t.weight}</span>
                <input type="number" inputMode="decimal" min="0.01" step="0.001" value={form.weight_kg} onChange={(e) => setForm({ ...form, weight_kg: e.target.value })} /></label>
            {error && <p className="floor-error" role="alert">{error}</p>}
            <button className="floor-big" disabled={busy}>{busy ? t.saving : t.save}</button>
        </form>
    )
}

function RollCard({ t, roll }) {
    return (
        <div className="floor-card">
            <strong>{roll.code}</strong>
            <span>{[roll.fabric, roll.color, roll.design].filter(Boolean).join(' · ')}</span>
            <span>{num(roll.length)} {t[roll.unit]}</span>
            <span>{t.rack}: {roll.location || '—'}</span>
            {roll.quality && <span>{t.already}: {t[roll.quality] || roll.quality}</span>}
        </div>
    )
}

function useScan(send) {
    const [found, setFound] = useState(null)
    const scan = async (code) => {
        setFound(null)
        const res = await send(() => API.get('/floor/scan', { params: { code } }))
        if (res) setFound(res.data.found)
    }
    return [found, setFound, scan]
}

function Check({ t }) {
    const { busy, error, send } = useSend(t)
    const [found, setFound, scan] = useScan(send)
    const [notes, setNotes] = useState('')
    const [done, setDone] = useState('')

    if (done) return <Done t={t} text={done} onNext={() => { setDone(''); setFound(null); setNotes('') }} />
    const judge = async (disposition) => {
        const { inspect } = found
        const res = await send(() => (inspect.kind === 'grey'
            ? API.post(`/weaving/rolls/${inspect.roll_id}/inspect`, { disposition, notes })
            : API.post(`/processing/lots/${inspect.lot_id}/outputs/${inspect.output_id}/inspect`, { disposition, qc_notes: notes })))
        if (res) setDone(`${found.code}: ${t[disposition]}`)
    }
    return (
        <>
            <ScanBox t={t} busy={busy} onCode={scan} />
            {error && <p className="floor-error" role="alert">{error}</p>}
            {found?.kind === 'roll' && (
                <>
                    <RollCard t={t} roll={found} />
                    {found.inspect ? (
                        <>
                            <label><span>{t.reason}</span><input value={notes} maxLength={300} onChange={(e) => setNotes(e.target.value)} /></label>
                            <Quality t={t} busy={busy} onPick={judge} />
                        </>
                    ) : <p>{t.no_check}</p>}
                </>
            )}
            {found?.kind === 'lot' && <p>{t.no_check}</p>}
        </>
    )
}

function Process({ t, lots }) {
    const [lot, setLot] = useState(null)
    const [form, setForm] = useState({ meters: '', disposition: 'accepted' })
    const [code, setCode] = useState('')
    const key = useRef(newKey())
    const { busy, error, send } = useSend(t)

    if (code) return <Done t={t} code={code} text={`${num(form.meters)} ${t.meter}`} onNext={() => { setCode(''); setForm({ meters: '', disposition: 'accepted' }) }} />
    if (!lot) {
        if (lots.length === 0) return <p>{t.no_work}</p>
        return (
            <>
                <h2>{t.choose_lot}</h2>
                {lots.map((l) => (
                    <button key={l.lot_id} type="button" className="floor-row" onClick={() => setLot(l)}>
                        <strong>{l.lot_number}</strong>
                        <span>{[l.target_color, l.target_design].filter(Boolean).join(' · ')}</span>
                        <span>{l.job_worker}</span>
                    </button>
                ))}
            </>
        )
    }
    const save = async (e) => {
        e.preventDefault()
        const res = await send(() => API.post(`/processing/lots/${lot.lot_id}/receipts`, { idempotency_key: key.current, outputs: [form] }))
        if (!res) return
        key.current = newKey()
        const newest = res.data.outputs.reduce((a, b) => (Number(b.output_id) > Number(a.output_id) ? b : a))
        setCode(newest.than_code)
    }
    return (
        <form onSubmit={save}>
            <h2>{lot.lot_number}{lot.target_color && ` · ${lot.target_color}`}</h2>
            <label><span>{t.length} ({t.meter})</span>
                <input type="number" inputMode="decimal" min="0.01" step="0.01" required value={form.meters} onChange={(e) => setForm({ ...form, meters: e.target.value })} /></label>
            <Quality t={t} value={form.disposition} onPick={(disposition) => setForm({ ...form, disposition })} />
            {error && <p className="floor-error" role="alert">{error}</p>}
            <button className="floor-big" disabled={busy}>{busy ? t.saving : t.save}</button>
        </form>
    )
}

function Store({ t }) {
    const { busy, error, send } = useSend(t)
    const [found, setFound, scan] = useScan(send)
    const [rack, setRack] = useState('')
    const [done, setDone] = useState('')

    if (done) return <Done t={t} text={done} onNext={() => { setDone(''); setFound(null) }} />
    const move = async (e) => {
        e.preventDefault()
        const res = await send(() => API.post('/floor/move', { than_id: found.than_id, to_location: rack }))
        if (res) setDone(`${res.data.code} → ${res.data.location}`)
    }
    return (
        <>
            <ScanBox t={t} busy={busy} onCode={scan} />
            {error && <p className="floor-error" role="alert">{error}</p>}
            {found?.kind === 'roll' && <RollCard t={t} roll={found} />}
            {found?.than_id && (
                <form onSubmit={move}>
                    {/* The rack stays filled in, so a trolley of rolls goes to one rack quickly. */}
                    <label><span>{t.new_rack}</span><input required maxLength={80} value={rack} onChange={(e) => setRack(e.target.value)} /></label>
                    <button className="floor-big" disabled={busy}>{busy ? t.saving : t.move}</button>
                </form>
            )}
            {found?.kind === 'lot' && <div className="floor-card"><strong>{found.code}</strong><span>{found.target_color}</span></div>}
        </>
    )
}

const SCREENS = { weave: Weave, grey: Grey, check: Check, process: Process, store: Store }

export default function FloorApp({ user, onDesk, onLogout }) {
    const [lang, setLang] = useState(() => {
        const saved = localStorage.getItem(LANG_KEY) || navigator.language.slice(0, 2)
        return STRINGS[saved] ? saved : 'en'
    })
    const [jobs, setJobs] = useState([])
    const [work, setWork] = useState({ orders: [], lots: [] })
    const [job, setJob] = useState(null)
    const t = STRINGS[lang]
    const { error, send } = useSend(t)

    const loadWork = () => send(async () => setWork((await API.get('/floor/work')).data))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once when the screen opens
    useEffect(() => { send(async () => setJobs((await API.get('/floor/me')).data.jobs)) }, [])

    const open = async (j) => { await loadWork(); setJob(j) }
    const Screen = SCREENS[job]

    return (
        <div className="floor" lang={lang}>
            <header>
                {job ? <button type="button" onClick={() => setJob(null)}>← {t.back}</button> : <strong>{user.username}</strong>}
                <select aria-label={t.language} value={lang} onChange={(e) => { setLang(e.target.value); localStorage.setItem(LANG_KEY, e.target.value) }}>
                    {LANGUAGES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
                </select>
            </header>
            <main>
                <h1>{job ? t[job] : t.choose_job}</h1>
                {error && <p className="floor-error" role="alert">{error}</p>}
                {job ? <Screen t={t} orders={work.orders} lots={work.lots} reload={loadWork} /> : jobs.map((j) => (
                    <button key={j} type="button" className="floor-row" onClick={() => open(j)}><strong>{t[j]}</strong><span>{t[`${j}_hint`]}</span></button>
                ))}
            </main>
            {!job && (
                <footer>
                    <button type="button" onClick={onDesk}>{t.desk}</button>
                    <button type="button" onClick={onLogout}>{t.logout}</button>
                </footer>
            )}
        </div>
    )
}
