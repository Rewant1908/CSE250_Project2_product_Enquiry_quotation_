import { useEffect, useState } from 'react'
import API from '../../api'
import Field from '../manufacturing/Field'
import { errorText, money } from '../manufacturing/format'
import { saveFile } from './readSheet'

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const lastMonth = () => {
    const now = new Date()
    return { from: iso(new Date(now.getFullYear(), now.getMonth() - 1, 1)), to: iso(new Date(now.getFullYear(), now.getMonth(), 0)) }
}

export default function TallyPanel() {
    const [range, setRange] = useState(lastMonth)
    const [preview, setPreview] = useState(null)
    const [cfg, setCfg] = useState(null)
    const [saved, setSaved] = useState(false)
    const [error, setError] = useState('')

    useEffect(() => {
        API.get('/setup/tally/settings').then((r) => setCfg(r.data.settings)).catch((err) => setError(errorText(err)))
    }, [])

    const run = async (fn) => {
        setError('')
        try { await fn() } catch (err) { setError(errorText(err)) }
    }
    const check = (e) => {
        e.preventDefault()
        run(async () => setPreview((await API.get('/setup/tally/preview', { params: range })).data))
    }
    const download = (kind) => run(async () => {
        const { data } = await API.get(`/setup/tally/${kind}.xml`, { params: range })
        saveFile(`tally-${kind}-${range.from}-to-${range.to}.xml`, data, 'application/xml')
    })
    const save = (e) => {
        e.preventDefault()
        run(async () => {
            const { data } = await API.put('/setup/tally/settings', cfg)
            setCfg(data.settings)
            setSaved(true)
            setPreview(null)
        })
    }
    const setDate = (patch) => { setRange({ ...range, ...patch }); setPreview(null) }
    const text = (key, label, extra = {}) => (
        <Field label={label}>
            <input className="input" value={cfg[key]} onChange={(e) => { setCfg({ ...cfg, [key]: e.target.value }); setSaved(false) }} {...extra} />
        </Field>
    )

    return (
        <>
            <h3>Tally export</h3>
            <p className="mfg-hint">Sales invoices, receipts and credit notes for TallyPrime. Purchases and job-work bills are not included yet, so keep entering those in Tally.</p>
            <form className="mfg-form" onSubmit={check}>
                <Field label="From"><input className="input" type="date" required value={range.from} onChange={(e) => setDate({ from: e.target.value })} /></Field>
                <Field label="To"><input className="input" type="date" required value={range.to} onChange={(e) => setDate({ to: e.target.value })} /></Field>
                <button className="btn btn-primary" type="submit">Check totals</button>
            </form>
            {error && <p className="mfg-error" role="alert">{error}</p>}
            {preview && (
                <>
                    <dl className="mfg-facts">
                        {[['sales', 'Sales'], ['receipts', 'Receipts'], ['credit_notes', 'Credit notes']].map(([k, label]) => (
                            <div key={k}><dt>{label} ({preview[k].count})</dt><dd>{money(preview[k].amount)}</dd></div>
                        ))}
                    </dl>
                    {preview.warnings.map((w) => <p key={w} className="mfg-hint">Note: {w}.</p>)}
                    <ol className="setup-steps">
                        <li><button type="button" className="mfg-link" onClick={() => download('ledgers')}>Download ledgers</button> and import it in Tally under Import, then Masters.</li>
                        <li><button type="button" className="mfg-link" onClick={() => download('vouchers')}>Download vouchers</button> and import it under Import, then Transactions.</li>
                    </ol>
                    <p className="mfg-hint">Back up the Tally company first, and try one week in a copy of it before relying on this.</p>
                </>
            )}
            {cfg && (
                <form onSubmit={save}>
                    <h4>Ledger names in Tally</h4>
                    <p className="mfg-hint">These must match your accountant&rsquo;s ledgers exactly.</p>
                    <div className="mfg-form">
                        {text('company', 'Company name (blank = the open company)')}
                        {text('sales', 'Sales', { required: true })}
                        {text('cash', 'Cash', { required: true })}
                        {text('bank', 'Bank, UPI and cheque', { required: true })}
                        <Field label="Tax">
                            <select className="input" value={cfg.tax_mode} onChange={(e) => { setCfg({ ...cfg, tax_mode: e.target.value }); setSaved(false) }}>
                                <option value="single">One tax ledger (VAT)</option>
                                <option value="gst">GST (CGST, SGST, IGST)</option>
                            </select>
                        </Field>
                        {cfg.tax_mode === 'single' ? text('tax', 'Tax ledger', { required: true }) : (
                            <>
                                {text('home_state', 'First 2 digits of your GSTIN', { required: true, pattern: '\\d{2}', inputMode: 'numeric' })}
                                {text('cgst', 'CGST ledger', { required: true })}
                                {text('sgst', 'SGST ledger', { required: true })}
                                {text('igst', 'IGST ledger', { required: true })}
                            </>
                        )}
                        <button className="btn btn-secondary" type="submit">{saved ? 'Saved' : 'Save names'}</button>
                    </div>
                </form>
            )}
        </>
    )
}
