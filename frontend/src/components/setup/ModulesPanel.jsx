import { useEffect, useState } from 'react'
import API from '../../api'
import { errorText } from '../manufacturing/format'

export default function ModulesPanel({ onModules }) {
    const [modules, setModules] = useState([])
    const [error, setError] = useState('')
    const [saving, setSaving] = useState('')

    useEffect(() => {
        API.get('/setup/modules').then((r) => setModules(r.data.modules)).catch((err) => setError(errorText(err)))
    }, [])

    const toggle = async (m) => {
        setSaving(m.code)
        setError('')
        try {
            const { data } = await API.put(`/setup/modules/${m.code}`, { is_on: !m.is_on })
            setModules(data.modules)
            onModules(data.modules)
        } catch (err) {
            setError(errorText(err))
        } finally {
            setSaving('')
        }
    }

    return (
        <>
            <h3>Departments</h3>
            <p className="mfg-hint">Start with one department and switch on the rest when people are ready. Past records are kept.</p>
            {error && <p className="mfg-error" role="alert">{error}</p>}
            {['Manufacturing', 'Office'].map((group) => (
                <fieldset key={group} className="setup-group">
                    <legend>{group}</legend>
                    <p className="mfg-hint">{group === 'Manufacturing'
                        ? 'Off hides the process and stops new jobs. A process with open jobs cannot be switched off.'
                        : 'Off hides the screens from the menu.'}</p>
                    {modules.filter((m) => m.group === group).map((m) => (
                        <label key={m.code} className="setup-switch">
                            <input type="checkbox" checked={m.is_on} disabled={saving === m.code} onChange={() => toggle(m)} />
                            <span>{m.name}</span>
                        </label>
                    ))}
                </fieldset>
            ))}
        </>
    )
}
