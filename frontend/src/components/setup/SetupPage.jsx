import { useState } from 'react'
import ImportPanel from './ImportPanel'
import ModulesPanel from './ModulesPanel'
import StaffJobsPanel from './StaffJobsPanel'
import TallyPanel from './TallyPanel'
import '../manufacturing/manufacturing.css'
import './setup.css'

const SECTIONS = [['import', 'Import data'], ['modules', 'Departments'], ['staff', 'Staff phones'], ['tally', 'Tally export']]

export default function SetupPage({ onModules }) {
    const [section, setSection] = useState('import')
    return (
        <div className="mfg">
            <nav className="setup-nav" aria-label="Setup sections">
                {SECTIONS.map(([code, label]) => (
                    <button key={code} type="button" className={`btn ${section === code ? 'btn-primary' : 'btn-secondary'}`}
                        aria-pressed={section === code} onClick={() => setSection(code)}>{label}</button>
                ))}
            </nav>
            <section className="card" style={{ margin: 0 }}>
                {section === 'import' && <ImportPanel />}
                {section === 'modules' && <ModulesPanel onModules={onModules} />}
                {section === 'staff' && <StaffJobsPanel />}
                {section === 'tally' && <TallyPanel />}
            </section>
        </div>
    )
}
