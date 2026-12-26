import { useEffect, useState } from 'react'
import API from '../../api'
import { errorText } from '../manufacturing/format'
import { STRINGS } from '../floor/strings'

export default function StaffJobsPanel() {
    const [data, setData] = useState(null)
    const [error, setError] = useState('')

    useEffect(() => {
        API.get('/setup/staff-jobs').then((r) => setData(r.data)).catch((err) => setError(errorText(err)))
    }, [])

    const toggle = async (person, job) => {
        const jobs = person.jobs.includes(job) ? person.jobs.filter((j) => j !== job) : [...person.jobs, job]
        setError('')
        try {
            const res = await API.put(`/setup/staff-jobs/${person.member_id}`, { jobs })
            setData((d) => ({ ...d, staff: res.data.staff }))
        } catch (err) {
            setError(errorText(err))
        }
    }

    return (
        <>
            <h3>Staff phones</h3>
            <p className="mfg-hint">Choose the jobs each person sees on their phone. This tidies their screen; it does not change what their login is allowed to do.</p>
            {error && <p className="mfg-error" role="alert">{error}</p>}
            {data?.staff.length === 0 && <p className="mfg-hint">No staff yet. Invite them from Workspace, under Team.</p>}
            {data?.staff.length > 0 && (
                <div className="mfg-table">
                    <table>
                        <thead><tr><th>Person</th>{data.jobs.map((j) => <th key={j}>{STRINGS.en[j]}</th>)}</tr></thead>
                        <tbody>{data.staff.map((p) => (
                            <tr key={p.member_id}>
                                <td>{p.username}</td>
                                {data.jobs.map((j) => (
                                    <td key={j}><input type="checkbox" aria-label={`${p.username}: ${STRINGS.en[j]}`} checked={p.jobs.includes(j)} onChange={() => toggle(p, j)} /></td>
                                ))}
                            </tr>
                        ))}</tbody>
                    </table>
                </div>
            )}
        </>
    )
}
