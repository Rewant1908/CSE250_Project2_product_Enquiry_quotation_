import { useState, useEffect, Component } from 'react'
import CustomerForm         from './components/CustomerForm'
import QuotationForm        from './components/QuotationForm'
import QuotationHistory     from './components/QuotationHistory'
import AdminProductManager  from './components/AdminProductManager'
import OperationsDashboard  from './components/OperationsDashboard'
import BaleManager          from './components/BaleManager'
import RetailerManager      from './components/RetailerManager'
import SaleRecorder         from './components/SaleRecorder'
import SupplierManager      from './components/SupplierManager'
import LoginPage            from './components/LoginPage'
import DeadStockAnalytics   from './components/DeadStockAnalytics'
import AgentChat            from './components/AgentChat'
import AnalyticsDashboard   from './components/AnalyticsDashboard'
import DealerDashboard      from './components/DealerDashboard'
import DealerReceivables    from './components/DealerReceivables'
import DealerPendingOrders  from './components/DealerPendingOrders'
import DealerAgeingStock    from './components/DealerAgeingStock'
import DealerDispatches     from './components/DealerDispatches'
import Header               from './components/Header'
import Footer               from './components/Footer'
import SaasWorkspaceModal   from './components/SaasWorkspaceModal'
import ManufacturingHub     from './components/manufacturing/ManufacturingHub'
import SetupPage            from './components/setup/SetupPage'
import FloorApp             from './components/floor/FloorApp'
import API                  from './api'
import { USER_TABS, ADMIN_TABS, TAB_MODULE } from './constants/tabs'
// theme.css imported first so App.css admin styles always win on shared selectors
import './theme.css'
import './App.css'

const STORAGE_KEY = 'kt_impex_user'
const TOKEN_KEY   = 'kt_impex_token'

class TabErrorBoundary extends Component {
    constructor(props) {
        super(props)
        this.state = { hasError: false, error: null }
    }
    static getDerivedStateFromError(error) {
        return { hasError: true, error }
    }
    componentDidCatch(error, info) {
        console.error('Tab render error:', error, info)
    }
    componentDidUpdate(prevProps) {
        if (prevProps.tabKey !== this.props.tabKey) {
            this.setState({ hasError: false, error: null })
        }
    }
    render() {
        if (this.state.hasError) {
            return (
                <div style={{ padding: '2rem', maxWidth: 600, margin: '0 auto' }}>
                    <div style={{ background: '#fef2f2', border: '1px solid #fca5a5', borderRadius: 8, padding: '1.5rem' }}>
                        <h3 style={{ color: '#b91c1c', marginBottom: '0.5rem' }}>Something went wrong loading this tab</h3>
                        <p style={{ color: '#7f1d1d', fontSize: 14, marginBottom: '1rem' }}>
                            {this.state.error?.message || 'Unknown error'}
                        </p>
                        <button className="btn btn-primary"
                            onClick={() => this.setState({ hasError: false, error: null })}>
                            Try again
                        </button>
                    </div>
                </div>
            )
        }
        return this.props.children
    }
}

function App() {
    const [user, setUser] = useState(() => {
        try {
            const saved = localStorage.getItem(STORAGE_KEY)
            return saved ? JSON.parse(saved) : null
        } catch { return null }
    })
    const [activeTab, setActiveTab]           = useState(0)
    const [sessionExpired, setSessionExpired] = useState(false)
    const [prefillThan, setPrefillThan]       = useState(null)
    const [orgs, setOrgs]                     = useState([])
    const [workspaceOpen, setWorkspaceOpen]   = useState(false)
    const [modulesOff, setModulesOff]         = useState([])
    // null = decide by device: staff on a phone start on the phone screens
    const [floorChoice, setFloorChoice]       = useState(null)

    const handleQuoteThan = (thanOffer) => {
        setPrefillThan(thanOffer)
        setActiveTab(2) // Create Quotation tab
    }

    const handleLogin = (u) => {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(u))
        setUser(u)
        setActiveTab(u?.role === 'staff' ? 10 : 0)
    }

    const handleLogout = () => {
        localStorage.removeItem(STORAGE_KEY)
        localStorage.removeItem(TOKEN_KEY)
        setOrgs([])
        setWorkspaceOpen(false)
        setModulesOff([])
        setFloorChoice(null)
        setUser(null)
        setActiveTab(0)
    }

    const handleSwitchOrg = async (organization_id) => {
        try {
            const res = await API.post('/auth/switch-org', { organization_id })
            const d = res.data
            if (d.token) localStorage.setItem(TOKEN_KEY, d.token)
            const nextUser = {
                user_id:        d.user_id,
                username:       d.username,
                role:           d.role,
                platform_role:  d.platform_role || 'user',
                org_id:         d.org_id,
                org_name:       d.org_name,
                org_slug:       d.org_slug,
                plan:           d.plan || 'starter',
                invoice_prefix: d.invoice_prefix || 'KTI',
                logo_url:       d.logo_url || null,
            }
            localStorage.setItem(STORAGE_KEY, JSON.stringify(nextUser))
            setUser(nextUser)
            setActiveTab(d?.role === 'staff' ? 10 : 0)
        } catch (err) {
            console.error('Switch org failed:', err)
        }
    }

    useEffect(() => {
        if (!user?.user_id) return
        API.get('/saas/my-orgs').then(r => setOrgs(r.data?.orgs || [])).catch(() => {})
    }, [user?.user_id, user?.org_id])

    const showModules = (list) => setModulesOff(list.filter((m) => !m.is_on).map((m) => m.code))
    useEffect(() => {
        if (!['owner', 'admin', 'staff'].includes(user?.role)) return
        API.get('/setup/modules').then(r => showModules(r.data.modules)).catch(() => {})
    }, [user?.role, user?.org_id])

    useEffect(() => {
        const handleExpiry = () => {
            setSessionExpired(true)
            setTimeout(() => {
                setSessionExpired(false)
                handleLogout()
            }, 3000)
        }
        window.addEventListener('kt:session-expired', handleExpiry)
        return () => window.removeEventListener('kt:session-expired', handleExpiry)
    }, [])

    if (!user) return <LoginPage onLogin={handleLogin} />

    const isAdmin = user.role === 'admin' || user.role === 'owner'
    const isStaff = user.role === 'staff'
    const isInternal = isAdmin || isStaff
    const visibleTabs = (isAdmin ? [10, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 11] : [10, 7]) // Manufacturing first
        .filter((idx) => !modulesOff.includes(TAB_MODULE[idx]))
        .map((idx) => ({ label: ADMIN_TABS[idx], idx }))
    const resolvedTab = visibleTabs.some((t) => t.idx === activeTab) ? activeTab : 10
    const showFloor = isInternal && (floorChoice ?? (isStaff && window.matchMedia('(max-width: 640px)').matches))

    const sessionBanner = sessionExpired && (
        <div style={{
            position: 'fixed', top: 0, left: 0, right: 0, zIndex: 9999,
            background: '#b91c1c', color: '#fff', padding: '14px 24px',
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            fontFamily: 'sans-serif', fontSize: '15px', boxShadow: '0 2px 8px rgba(0,0,0,0.25)',
        }}>
            <span>⚠️ Your session has expired. Redirecting to login…</span>
            <button onClick={() => { setSessionExpired(false); handleLogout() }}
                style={{ background: 'none', border: '1px solid #fff', color: '#fff',
                         padding: '4px 12px', borderRadius: '4px', cursor: 'pointer' }}>
                Dismiss
            </button>
        </div>
    )

    const brandName = user.org_name || 'KT Impex'
    const brandInitials = brandName.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || 'KT'

    if (showFloor) return (
        <>
            {sessionBanner}
            <FloorApp user={user} onDesk={() => setFloorChoice(false)} onLogout={handleLogout} />
        </>
    )

    // ── Internal Operations / Admin / Weaving Staff layout ─────────────────
    if (isInternal) return (
        <div className="app">
            {sessionBanner}
            <header className="navbar">
                <div className="brand">
                    {user.logo_url ? (
                        <img src={user.logo_url} alt={brandName} style={{ width: 38, height: 38, borderRadius: 8, objectFit: 'cover' }} />
                    ) : (
                        <span className="brand-mark">{brandInitials}</span>
                    )}
                    <span className="brand-copy">
                        <span className="brand-name">{brandName}</span>
                        <span className="brand-sub">Textile Manufacturing &amp; Wholesale ERP · {String(user.plan || 'starter').toUpperCase()}</span>
                    </span>
                </div>
                <div className="userbar" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    {orgs.length > 1 && (
                        <select className="input" style={{ width: 'auto', padding: '4px 8px', fontSize: 12 }}
                            value={user.org_id || ''} onChange={e => handleSwitchOrg(Number(e.target.value))}>
                            {orgs.map(o => <option key={o.organization_id} value={o.organization_id}>{o.name} ({o.org_role})</option>)}
                        </select>
                    )}
                    <button type="button" className="btn btn-secondary" style={{ fontSize: 12, padding: '5px 10px' }}
                        onClick={() => setFloorChoice(true)}>
                        Phone screens
                    </button>
                    {isAdmin && (
                        <button type="button" className="btn btn-secondary" style={{ fontSize: 12, padding: '5px 10px' }}
                            onClick={() => setWorkspaceOpen(true)}>
                            ⚙ Workspace
                        </button>
                    )}
                    <span className="user-pill">{user.role === 'owner' ? 'Owner' : user.role === 'staff' ? 'Staff' : 'Admin'}: {user.username}</span>
                    <button className="btn btn-logout" onClick={handleLogout}>Logout</button>
                </div>
            </header>
            <nav className="tabs">
                {visibleTabs.map(({ label, idx }) => (
                    <button key={idx}
                        className={`tab-btn ${resolvedTab === idx ? 'active' : ''}`}
                        onClick={() => setActiveTab(idx)}>
                        {label}
                    </button>
                ))}
            </nav>
            <main className="content">
                <TabErrorBoundary tabKey={resolvedTab}>
                    {isAdmin && resolvedTab === 0  && <OperationsDashboard   user={user} />}
                    {isAdmin && resolvedTab === 1  && <DeadStockAnalytics    user={user} />}
                    {isAdmin && resolvedTab === 2  && <AnalyticsDashboard    user={user} />}
                    {isAdmin && resolvedTab === 3  && <SaleRecorder          user={user} />}
                    {isAdmin && resolvedTab === 4  && <RetailerManager       user={user} />}
                    {isAdmin && resolvedTab === 5  && <SupplierManager       user={user} />}
                    {isAdmin && resolvedTab === 6  && <BaleManager           user={user} />}
                    {resolvedTab === 7             && <QuotationHistory      user={user} />}
                    {isAdmin && resolvedTab === 8  && <AdminProductManager   user={user} />}
                    {isAdmin && resolvedTab === 9  && <AgentChat             user={user} />}
                    {resolvedTab === 10            && <ManufacturingHub      user={user} />}
                    {isAdmin && resolvedTab === 11 && <SetupPage             onModules={showModules} />}
                </TabErrorBoundary>
            </main>
            <footer className="admin-footer">
                <div className="admin-footer-inner">
                    <p className="admin-footer-text">{brandName} | Textile ERP Wholesale &amp; Factory Sourcing Portal</p>
                </div>
            </footer>
            {isAdmin && workspaceOpen && (
                <SaasWorkspaceModal
                    user={user}
                    onClose={() => setWorkspaceOpen(false)}
                    onOrgUpdated={(updatedOrg) => {
                        const nextUser = {
                            ...user,
                            org_name: updatedOrg.name || user.org_name,
                            invoice_prefix: updatedOrg.invoice_prefix || user.invoice_prefix,
                            logo_url: updatedOrg.logo_url !== undefined ? updatedOrg.logo_url : user.logo_url,
                            plan: updatedOrg.plan || user.plan,
                        }
                        localStorage.setItem(STORAGE_KEY, JSON.stringify(nextUser))
                        setUser(nextUser)
                    }}
                />
            )}
        </div>
    )

    // ── Dealer layout ─────────────────────────────────────────────────────────
    return (
        <div className="dealer-page">
            {sessionBanner}
            <Header user={user} onLogout={handleLogout} orgs={orgs} onSwitchOrg={handleSwitchOrg} />
            <nav className="kt-tabs">
                {USER_TABS.map((tab, i) => (
                    <button key={i}
                        className={`kt-tab-btn ${activeTab === i ? 'active' : ''}`}
                        onClick={() => setActiveTab(i)}>
                        {tab}
                    </button>
                ))}
            </nav>
            <main className="kt-content">
                <TabErrorBoundary tabKey={activeTab}>
                    {activeTab === 0 && <DealerDashboard     user={user} onQuoteThan={handleQuoteThan} />}
                    {activeTab === 1 && <CustomerForm        user={user} />}
                    {activeTab === 2 && <QuotationForm       user={user} prefillThan={prefillThan} onPrefillConsumed={() => setPrefillThan(null)} />}
                    {activeTab === 3 && <QuotationHistory    user={user} />}
                    {activeTab === 4 && <DealerReceivables   user={user} />}
                    {activeTab === 5 && <DealerPendingOrders user={user} />}
                    {activeTab === 6 && <DealerAgeingStock   user={user} onQuoteThan={handleQuoteThan} />}
                    {activeTab === 7 && <DealerDispatches    user={user} />}
                </TabErrorBoundary>
            </main>
            <Footer brandName={brandName} />
        </div>
    )
}

export default App
