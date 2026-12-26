import { useEffect, useRef, useState } from 'react'
import API from '../../api'
import RollQr from '../ui/RollQr'
import { errorText } from '../manufacturing/format'
import { readFile, saveFile, toCsv } from './readSheet'

export default function ImportPanel() {
    const [types, setTypes] = useState([])
    const [history, setHistory] = useState([])
    const [type, setType] = useState('rolls')
    const [file, setFile] = useState(null)
    const [result, setResult] = useState(null)
    const [error, setError] = useState('')
    const [busy, setBusy] = useState(false)
    const picker = useRef(null)

    const load = () => API.get('/setup/imports')
        .then((r) => { setTypes(r.data.types); setHistory(r.data.history) })
        .catch((err) => setError(errorText(err)))
    useEffect(() => { load() }, [])

    const current = types.find((t) => t.code === type)
    const reset = () => {
        setFile(null); setResult(null); setError('')
        if (picker.current) picker.current.value = ''
    }

    const send = async (sheet, commit) => {
        setBusy(true)
        setError('')
        try {
            const { data } = await API.post('/setup/imports', { type, header: sheet.header, rows: sheet.rows, file_name: sheet.name, commit })
            setResult(data)
            if (data.committed) load()
        } catch (err) {
            setError(errorText(err))
        } finally {
            setBusy(false)
        }
    }
    const pick = async (e) => {
        const chosen = e.target.files[0]
        setResult(null)
        setError('')
        if (!chosen) return
        try {
            const sheet = { name: chosen.name, ...(await readFile(chosen)) }
            setFile(sheet)
            await send(sheet, false)
        } catch (err) {
            setError(err.message || 'Could not read this file')
        }
    }

    return (
        <>
            <h3>Import data</h3>
            <p className="mfg-hint">Load what you already have in Excel. The file is checked first, and nothing is saved until every row is right.</p>
            <div className="setup-choices" role="group" aria-label="What to import">
                {types.map((t) => (
                    <button key={t.code} type="button" className={`btn ${type === t.code ? 'btn-primary' : 'btn-secondary'}`}
                        aria-pressed={type === t.code} onClick={() => { setType(t.code); reset() }}>{t.name}</button>
                ))}
            </div>
            {current && (
                <p className="setup-columns">
                    Columns: {current.columns.map((c, i) => (
                        <span key={c.label}>{i > 0 && ', '}{c.required ? <strong>{c.label}</strong> : c.label}</span>
                    ))}. Bold ones are required.{' '}
                    <button type="button" className="mfg-link"
                        onClick={() => saveFile(`${type}-template.csv`, toCsv([current.columns.map((c) => c.label), current.example]), 'text/csv')}>
                        Download a template
                    </button>
                </p>
            )}
            <label className="mfg-field setup-file">
                <span>Excel (.xlsx) or CSV file. The first sheet is used, with column names in row 1.</span>
                <input ref={picker} className="input" type="file" accept=".xlsx,.csv" onChange={pick} disabled={busy} />
            </label>

            {busy && <p className="mfg-hint" role="status">Checking…</p>}
            {error && <p className="mfg-error" role="alert">{error}</p>}

            {result && !result.committed && result.error_count > 0 && (
                <div role="alert">
                    <h4>{result.error_count} {result.error_count === 1 ? 'problem' : 'problems'} to fix. Nothing was saved.</h4>
                    <div className="mfg-table mfg-rolls">
                        <table>
                            <thead><tr><th>Row</th><th>Problem</th></tr></thead>
                            <tbody>{result.errors.map((e, i) => <tr key={i}><td>{e.row}</td><td>{e.message}</td></tr>)}</tbody>
                        </table>
                    </div>
                    {result.error_count > result.errors.length && <p className="mfg-hint">Showing the first {result.errors.length}.</p>}
                    <p className="mfg-hint">Correct the file in Excel and choose it again.</p>
                </div>
            )}
            {result && result.ignored_columns.length > 0 && !result.committed && (
                <p className="mfg-hint">These columns will not be imported: {result.ignored_columns.join(', ')}.</p>
            )}
            {result && !result.committed && result.error_count === 0 && (
                <div>
                    <h4>Ready to import {result.row_count.toLocaleString()} rows</h4>
                    <dl className="mfg-facts">
                        {Object.entries(result.totals).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v.toLocaleString()}</dd></div>)}
                    </dl>
                    <p className="mfg-hint">Compare these totals with your own books before importing.</p>
                    <div className="mfg-actions">
                        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => send(file, true)}>Import {result.row_count.toLocaleString()} rows</button>
                        <button type="button" className="btn btn-secondary" disabled={busy} onClick={reset}>Cancel</button>
                    </div>
                </div>
            )}
            {result?.committed && (
                <div role="status">
                    <h4>Imported {result.row_count.toLocaleString()} rows</h4>
                    {result.roll_codes.length > 0 && (
                        <>
                            <button type="button" className="btn btn-secondary" onClick={() => window.print()}>Print QR labels</button>
                            <div className="print-area setup-labels">
                                {result.roll_codes.map((c) => <div key={c}><RollQr code={c} size={96} /><strong>{c}</strong></div>)}
                            </div>
                        </>
                    )}
                </div>
            )}

            {history.length > 0 && (
                <>
                    <h4>Past imports</h4>
                    <div className="mfg-table">
                        <table>
                            <thead><tr><th>Date</th><th>What</th><th>File</th><th>Rows</th><th>By</th></tr></thead>
                            <tbody>{history.map((h) => (
                                <tr key={h.batch_id}>
                                    <td>{new Date(h.created_at).toLocaleString()}</td>
                                    <td>{types.find((t) => t.code === h.import_type)?.name}</td>
                                    <td>{h.file_name || '—'}</td><td>{h.row_count}</td><td>{h.imported_by || '—'}</td>
                                </tr>
                            ))}</tbody>
                        </table>
                    </div>
                </>
            )}
        </>
    )
}
