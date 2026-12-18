/**
 * Header.jsx — Dealer-facing sticky header
 * Only rendered when user.role !== 'admin'.
 * Receives: user, onLogout
 */
export default function Header({ user, onLogout, orgs = [], onSwitchOrg }) {
    const brandName = user?.org_name || 'KT Impex'
    const initials = brandName.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || 'KT'
    return (
        <header className="kt-header">
            <div className="kt-header-brand">
                {user?.logo_url ? (
                    <img src={user.logo_url} alt={brandName} style={{ width: 38, height: 38, borderRadius: 8, objectFit: 'cover' }} />
                ) : (
                    <div className="kt-header-mark">{initials}</div>
                )}
                <div>
                    <span className="kt-header-name">{brandName}</span>
                    <span className="kt-header-sub">Premium Textile Wholesale</span>
                </div>
            </div>
            <div className="kt-header-user" style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                {orgs.length > 1 && onSwitchOrg && (
                    <select className="kt-btn-logout" style={{ background: '#fffdf8', color: '#221715' }}
                        value={user.org_id || ''} onChange={e => onSwitchOrg(Number(e.target.value))}>
                        {orgs.map(o => <option key={o.organization_id} value={o.organization_id}>{o.name} ({o.org_role})</option>)}
                    </select>
                )}
                <span className="kt-user-pill">Dealer: {user.username}</span>
                <button className="kt-btn-logout" onClick={onLogout}>Logout</button>
            </div>
        </header>
    )
}
