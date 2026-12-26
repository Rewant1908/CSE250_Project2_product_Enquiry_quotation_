import { useCallback, useEffect, useState } from 'react'
import API from '../../api'
import { useLiveSync } from '../../utils/portalSync'
import WeavingDashboard from '../weaving/WeavingDashboard'
import ProcessLots from './ProcessLots'
import './manufacturing.css'

export default function ManufacturingHub({ user }) {
    const [processes, setProcesses] = useState([])
    const [selected, setSelected] = useState(null)
    const [error, setError] = useState('')

    const load = useCallback(async () => {
        try {
            const res = await API.get('/processing/summary')
            setProcesses(res.data.processes.filter((p) => p.is_on))
            setError('')
        } catch (err) {
            setError(err?.response?.data?.error || 'Could not load manufacturing processes')
        }
    }, [])
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is only set after the request resolves
    useEffect(() => { load() }, [load])
    useLiveSync(load)

    const active = processes.find((p) => p.code === selected)

    return (
        <div className="mfg">
            <nav className="mfg-processes" aria-label="Manufacturing processes">
                {processes.map((p) => (
                    <button
                        key={p.code}
                        type="button"
                        className={`mfg-process ${selected === p.code ? 'active' : ''}`}
                        aria-pressed={selected === p.code}
                        disabled={!p.engine}
                        onClick={() => setSelected(p.code)}
                    >
                        <strong>{p.name}</strong>
                        <span>{p.flow}</span>
                        <span className="mfg-process-state">
                            {!p.engine
                                ? 'Not built yet'
                                : p.open === 0
                                    ? 'Nothing open'
                                    : `${p.open} open · ${p.pending_qty.toLocaleString()} m ${p.engine === 'weaving' ? 'to weave' : 'pending'}`}
                            {p.overdue > 0 && <em> · {p.overdue} overdue</em>}
                        </span>
                    </button>
                ))}
            </nav>
            {error && <p className="mfg-error" role="alert">{error}</p>}
            {!active && !error && <p className="mfg-hint">Choose a process to see its work.</p>}
            {active?.engine === 'weaving' && <WeavingDashboard user={user} />}
            {active?.engine === 'lot' && <ProcessLots key={active.code} process={active} user={user} />}
        </div>
    )
}
