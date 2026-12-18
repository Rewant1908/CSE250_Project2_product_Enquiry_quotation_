import { useCallback, useEffect, useState } from 'react'
import API from '../api'

export default function SaasWorkspaceModal({ user, onClose, onOrgUpdated }) {
    const [tab, setTab]         = useState('settings') // settings | team | usage | super
    const [loading, setLoading] = useState(true)
    const [toast, setToast]     = useState(null)

    const [org, setOrg]         = useState(null)
    const [usage, setUsage]     = useState(null)
    const [form, setForm]       = useState({
        name: '', currency: 'NPR', tax_rate: '13', invoice_prefix: 'KTI',
        logo_url: '', phone: '', email: '', address: '',
        whatsapp_phone_number_id: '', whatsapp_verify_token: '', whatsapp_token: '',
    })
    const [savingOrg, setSavingOrg] = useState(false)
    const [auditLogs, setAuditLogs] = useState([])
    const [exporting, setExporting] = useState(false)

    const [members, setMembers]         = useState([])
    const [invitations, setInvitations] = useState([])
    const [invEmail, setInvEmail]       = useState('')
    const [invRole, setInvRole]         = useState('dealer')
    const [invSaving, setInvSaving]     = useState(false)
    const [lastInviteUrl, setLastInviteUrl] = useState('')

    const [superOrgs, setSuperOrgs] = useState([])
    const [billingInfo, setBillingInfo] = useState({ plans: [], history: [], plan_expires_at: null })
    const [billingCycle, setBillingCycle] = useState('monthly')
    const [payGateway, setPayGateway] = useState('khalti')
    const [checkingOut, setCheckingOut] = useState('')

    const notify = (msg, type = 'success') => {
        setToast({ msg, type })
        setTimeout(() => setToast(null), 3500)
    }

    const loadAll = useCallback(async () => {
        setLoading(true)
        try {
            const [orgRes, memRes] = await Promise.all([
                API.get('/saas/organization'),
                API.get('/saas/members'),
            ])
            const o = orgRes.data?.organization
            setOrg(o)
            setUsage(orgRes.data?.usage)
            if (o) {
                setForm({
                    name: o.name || '',
                    currency: o.currency || 'NPR',
                    tax_rate: String(o.tax_rate ?? 13),
                    invoice_prefix: o.invoice_prefix || 'KTI',
                    logo_url: o.logo_url || '',
                    phone: o.phone || '',
                    email: o.email || '',
                    address: o.address || '',
                    whatsapp_phone_number_id: o.whatsapp_phone_number_id || '',
                    whatsapp_verify_token: o.whatsapp_verify_token || '',
                    whatsapp_token: '',
                })
            }
            setMembers(memRes.data?.members || [])
            setInvitations(memRes.data?.invitations || [])
            const [auditRes, billRes] = await Promise.all([
                API.get('/saas/audit-logs?limit=60').catch(() => ({ data: { logs: [] } })),
                API.get('/saas/billing').catch(() => ({ data: { plans: [], history: [] } })),
            ])
            setAuditLogs(auditRes.data?.logs || [])
            setBillingInfo(billRes.data || { plans: [], history: [] })
            if (user?.platform_role === 'super_admin') {
                const sRes = await API.get('/saas/super/organizations').catch(() => ({ data: { organizations: [] } }))
                setSuperOrgs(sRes.data?.organizations || [])
            }
        } catch (err) {
            notify(err?.response?.data?.error || 'Could not load workspace settings', 'error')
        } finally {
            setLoading(false)
        }
    }, [user?.platform_role])

    useEffect(() => { loadAll() }, [loadAll])

    const handleSaveOrg = async (e) => {
        e.preventDefault()
        setSavingOrg(true)
        try {
            const res = await API.put('/saas/organization', {
                ...form,
                tax_rate: Number(form.tax_rate),
            })
            notify('Organization billing & branding saved', 'success')
            if (onOrgUpdated && res.data?.organization) onOrgUpdated(res.data.organization)
            await loadAll()
        } catch (err) {
            notify(err?.response?.data?.error || 'Failed to save settings', 'error')
        } finally {
            setSavingOrg(false)
        }
    }

    const handleInvite = async (e) => {
        e.preventDefault()
        if (!invEmail.trim()) return
        setInvSaving(true)
        try {
            const res = await API.post('/saas/invitations', { email: invEmail.trim(), role: invRole })
            setLastInviteUrl(res.data?.invitation?.invite_url || '')
            setInvEmail('')
            notify('Invitation generated!', 'success')
            await loadAll()
        } catch (err) {
            notify(err?.response?.data?.error || 'Could not send invitation', 'error')
        } finally {
            setInvSaving(false)
        }
    }

    const handleMemberChange = async (memberId, patch) => {
        try {
            await API.patch(`/saas/members/${memberId}`, patch)
            notify('Member updated', 'success')
            await loadAll()
        } catch (err) {
            notify(err?.response?.data?.error || 'Update failed', 'error')
        }
    }

    const handleRevokeInvite = async (inviteId) => {
        try {
            await API.delete(`/saas/invitations/${inviteId}`)
            notify('Invitation revoked', 'success')
            await loadAll()
        } catch (err) {
            notify(err?.response?.data?.error || 'Revoke failed', 'error')
        }
    }

    const handleDownloadExport = async () => {
        setExporting(true)
        try {
            const res = await API.get('/saas/export')
            const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: 'application/json' })
            const url = URL.createObjectURL(blob)
            const a = document.createElement('a')
            a.href = url
            a.download = `erp-export-${org?.slug || org?.organization_id || 'org'}.json`
            document.body.appendChild(a)
            a.click()
            a.remove()
            URL.revokeObjectURL(url)
            notify('Tenant data export downloaded', 'success')
        } catch (err) {
            notify(err?.response?.data?.error || 'Export failed', 'error')
        } finally {
            setExporting(false)
        }
    }

    const handleSuperPatch = async (targetOrgId, patch) => {
        try {
            await API.patch(`/saas/super/organizations/${targetOrgId}`, patch)
            notify('Tenant updated', 'success')
            await loadAll()
        } catch (err) {
            notify(err?.response?.data?.error || 'Super-admin update failed', 'error')
        }
    }

    const handleSubscribe = async (planId) => {
        setCheckingOut(planId)
        try {
            const res = await API.post('/saas/billing/checkout', {
                plan: planId,
                billing_cycle: billingCycle,
                payment_gateway: payGateway,
            })
            if (res.data?.activated) {
                notify(`Plan switched to ${planId.toUpperCase()}`, 'success')
            } else if (res.data?.gateway?.payment_url) {
                window.open(res.data.gateway.payment_url, '_blank', 'noopener')
                notify(`Checkout initiated via ${payGateway}. Complete payment and click Verify.`, 'success')
            } else {
                notify(`Invoice ${res.data?.billing?.billing_number} created (${payGateway}). Click Verify/Confirm to activate.`, 'success')
            }
            await loadAll()
        } catch (err) {
            notify(err?.response?.data?.error || 'Checkout failed', 'error')
        } finally {
            setCheckingOut('')
        }
    }

    const handleVerifyBilling = async (billingId) => {
        try {
            const res = await API.post('/saas/billing/verify', { billing_id: billingId })
            notify(`Plan upgraded to ${String(res.data?.organization?.plan || '').toUpperCase()}!`, 'success')
            if (onOrgUpdated && res.data?.organization && org) {
                onOrgUpdated({ ...org, plan: res.data.organization.plan })
            }
            await loadAll()
        } catch (err) {
            notify(err?.response?.data?.error || 'Verification failed', 'error')
        }
    }

    const seatPct = usage ? Math.min(100, Math.round((usage.active_members / Math.max(1, usage.max_users)) * 100)) : 0
    const aiPct   = usage ? Math.min(100, Math.round((usage.ai_messages_used / Math.max(1, usage.max_ai_messages_mo)) * 100)) : 0

    return (
        <div className="kt-modal-overlay" onClick={onClose}>
            <div className="kt-modal" style={{ maxWidth: 840, width: '96%', background: '#ffffff', color: '#1e293b' }} onClick={e => e.stopPropagation()}>
                <div className="kt-modal-header">
                    <div>
                        <h3 style={{ margin: 0 }}>SaaS Workspace &amp; Organization Settings</h3>
                        <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>
                            {org?.name || user?.org_name || 'Workspace'} · Plan: <strong style={{ textTransform: 'uppercase' }}>{org?.plan || 'starter'}</strong>
                        </div>
                    </div>
                    <button className="kt-modal-close" onClick={onClose}>✕</button>
                </div>

                <div style={{ display: 'flex', gap: 8, padding: '10px 24px', borderBottom: '1px solid #e2e8f0', flexWrap: 'wrap', background: '#f8fafc' }}>
                    <button className={`btn ${tab === 'settings' ? 'btn-primary' : 'btn-secondary'}`} style={{ fontSize: 12 }} onClick={() => setTab('settings')}>🏢 Branding &amp; Tax</button>
                    <button className={`btn ${tab === 'team' ? 'btn-primary' : 'btn-secondary'}`} style={{ fontSize: 12 }} onClick={() => setTab('team')}>👥 Team &amp; Invites ({members.length})</button>
                    <button className={`btn ${tab === 'usage' ? 'btn-primary' : 'btn-secondary'}`} style={{ fontSize: 12 }} onClick={() => setTab('usage')}>💳 Plan &amp; Billing</button>
                    <button className={`btn ${tab === 'audit' ? 'btn-primary' : 'btn-secondary'}`} style={{ fontSize: 12 }} onClick={() => setTab('audit')}>🧾 Audit &amp; Export ({auditLogs.length})</button>
                    {user?.platform_role === 'super_admin' && (
                        <button className={`btn ${tab === 'super' ? 'btn-primary' : 'btn-secondary'}`} style={{ fontSize: 12 }} onClick={() => setTab('super')}>🛡️ Super-Admin Console</button>
                    )}
                </div>

                <div className="kt-modal-body" style={{ padding: '1.25rem' }}>
                    {toast && (
                        <div style={{
                            marginBottom: 12, padding: '8px 12px', borderRadius: 6, fontSize: 13, fontWeight: 600,
                            background: toast.type === 'error' ? '#fee2e2' : '#dcfce7',
                            color: toast.type === 'error' ? '#991b1b' : '#166534',
                        }}>
                            {toast.msg}
                        </div>
                    )}
                    {loading && <p style={{ color: '#64748b' }}>Loading workspace settings…</p>}

                    {!loading && tab === 'settings' && (
                        <form onSubmit={handleSaveOrg}>
                            <div className="form-grid">
                                <div className="form-group">
                                    <label>Business / Organization Name *</label>
                                    <input required value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} />
                                </div>
                                <div className="form-group">
                                    <label>Invoice Prefix</label>
                                    <input maxLength={12} value={form.invoice_prefix} onChange={e => setForm(f => ({ ...f, invoice_prefix: e.target.value.toUpperCase() }))} placeholder="e.g. KTI" />
                                </div>
                                <div className="form-group">
                                    <label>Default Currency</label>
                                    <select value={form.currency} onChange={e => setForm(f => ({ ...f, currency: e.target.value }))}>
                                        <option value="NPR">NPR (Nepalese Rupee)</option>
                                        <option value="INR">INR (Indian Rupee)</option>
                                        <option value="USD">USD (US Dollar)</option>
                                        <option value="BDT">BDT (Bangladeshi Taka)</option>
                                    </select>
                                </div>
                                <div className="form-group">
                                    <label>VAT / GST Rate (%)</label>
                                    <input type="number" step="0.01" min="0" max="50" value={form.tax_rate} onChange={e => setForm(f => ({ ...f, tax_rate: e.target.value }))} />
                                </div>
                                <div className="form-group">
                                    <label>Contact Phone</label>
                                    <input value={form.phone} onChange={e => setForm(f => ({ ...f, phone: e.target.value }))} />
                                </div>
                                <div className="form-group">
                                    <label>Billing Email</label>
                                    <input type="email" value={form.email} onChange={e => setForm(f => ({ ...f, email: e.target.value }))} />
                                </div>
                                <div className="form-group">
                                    <label>White-Label Logo URL (optional)</label>
                                    <input value={form.logo_url} onChange={e => setForm(f => ({ ...f, logo_url: e.target.value }))} placeholder="https://..." />
                                </div>
                                <div className="form-group">
                                    <label>Business Address</label>
                                    <input value={form.address} onChange={e => setForm(f => ({ ...f, address: e.target.value }))} />
                                </div>
                                <div className="form-group">
                                    <label>WhatsApp Phone Number ID</label>
                                    <input value={form.whatsapp_phone_number_id} onChange={e => setForm(f => ({ ...f, whatsapp_phone_number_id: e.target.value }))} placeholder="Meta Cloud phone_number_id" />
                                </div>
                                <div className="form-group">
                                    <label>WhatsApp Verify Token</label>
                                    <input value={form.whatsapp_verify_token} onChange={e => setForm(f => ({ ...f, whatsapp_verify_token: e.target.value }))} placeholder="Webhook verify token" />
                                </div>
                                <div className="form-group">
                                    <label>WhatsApp Access Token {org?.has_whatsapp_token ? '(Configured)' : '(optional)'}</label>
                                    <input type="password" value={form.whatsapp_token} onChange={e => setForm(f => ({ ...f, whatsapp_token: e.target.value }))} placeholder="Leave blank to keep existing" />
                                </div>
                            </div>
                            <div style={{ marginTop: 14, display: 'flex', justifyContent: 'flex-end' }}>
                                <button type="submit" className="btn btn-primary" disabled={savingOrg}>
                                    {savingOrg ? 'Saving…' : 'Save Organization Settings'}
                                </button>
                            </div>
                        </form>
                    )}

                    {!loading && tab === 'team' && (
                        <div>
                            <form onSubmit={handleInvite} style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8, padding: 12, marginBottom: 14 }}>
                                <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>Invite Team Member or Dealer</div>
                                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                                    <input type="email" required className="input" style={{ flex: 1, minWidth: 200 }} placeholder="teammate@company.com"
                                        value={invEmail} onChange={e => setInvEmail(e.target.value)} />
                                    <select className="input" style={{ width: 130 }} value={invRole} onChange={e => setInvRole(e.target.value)}>
                                        <option value="dealer">Dealer</option>
                                        <option value="staff">Staff</option>
                                        <option value="admin">Admin</option>
                                    </select>
                                    <button type="submit" className="btn btn-primary" disabled={invSaving}>
                                        {invSaving ? 'Inviting…' : 'Generate Invite Link'}
                                    </button>
                                </div>
                                {lastInviteUrl && (
                                    <div style={{ marginTop: 8, fontSize: 12, background: '#dcfce7', padding: '6px 10px', borderRadius: 6, wordBreak: 'break-all' }}>
                                        Invite Link: <strong>{lastInviteUrl}</strong>
                                    </div>
                                )}
                            </form>

                            <h4 style={{ marginBottom: 6, fontSize: 13 }}>Active Members ({members.length})</h4>
                            <table className="detail-table" style={{ width: '100%', fontSize: 12, marginBottom: 16 }}>
                                <thead><tr><th>Username</th><th>Email</th><th>Role</th><th>Status</th><th>Action</th></tr></thead>
                                <tbody>
                                    {members.map(m => (
                                        <tr key={m.member_id}>
                                            <td><strong>{m.username}</strong></td>
                                            <td>{m.email || '—'}</td>
                                            <td>
                                                <select className="input" style={{ fontSize: 12, padding: '2px 6px' }} value={m.role}
                                                    disabled={m.role === 'owner' && m.user_id === user?.user_id}
                                                    onChange={e => handleMemberChange(m.member_id, { role: e.target.value })}>
                                                    <option value="owner">owner</option>
                                                    <option value="admin">admin</option>
                                                    <option value="staff">staff</option>
                                                    <option value="dealer">dealer</option>
                                                </select>
                                            </td>
                                            <td>{m.is_active ? 'Active' : 'Suspended'}</td>
                                            <td>
                                                {m.user_id !== user?.user_id && (
                                                    <button type="button" className="btn btn-secondary" style={{ fontSize: 11, padding: '2px 8px' }}
                                                        onClick={() => handleMemberChange(m.member_id, { is_active: !m.is_active })}>
                                                        {m.is_active ? 'Disable' : 'Enable'}
                                                    </button>
                                                )}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>

                            {invitations.length > 0 && (
                                <>
                                    <h4 style={{ marginBottom: 6, fontSize: 13 }}>Pending Invitations ({invitations.length})</h4>
                                    <table className="detail-table" style={{ width: '100%', fontSize: 12 }}>
                                        <thead><tr><th>Email</th><th>Role</th><th>Expires</th><th>Action</th></tr></thead>
                                        <tbody>
                                            {invitations.map(inv => (
                                                <tr key={inv.invite_id}>
                                                    <td>{inv.email}</td>
                                                    <td>{inv.role}</td>
                                                    <td>{String(inv.expires_at).slice(0, 10)}</td>
                                                    <td>
                                                        <button type="button" className="btn btn-decline" style={{ fontSize: 11, padding: '2px 8px' }}
                                                            onClick={() => handleRevokeInvite(inv.invite_id)}>
                                                            Revoke
                                                        </button>
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </>
                            )}
                        </div>
                    )}

                    {!loading && tab === 'usage' && usage && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                            <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8, padding: 14 }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, fontWeight: 700, marginBottom: 6 }}>
                                    <span>Team Seats Used</span>
                                    <span>{usage.active_members} / {usage.max_users}</span>
                                </div>
                                <div style={{ height: 10, background: '#e2e8f0', borderRadius: 6, overflow: 'hidden' }}>
                                    <div style={{ width: `${seatPct}%`, height: '100%', background: seatPct > 85 ? '#dc2626' : '#0f766e' }} />
                                </div>
                            </div>
                            <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8, padding: 14 }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, fontWeight: 700, marginBottom: 6 }}>
                                    <span>Monthly AI Agent Messages ({org?.usage_period})</span>
                                    <span>{usage.ai_messages_used} / {usage.max_ai_messages_mo}</span>
                                </div>
                                <div style={{ height: 10, background: '#e2e8f0', borderRadius: 6, overflow: 'hidden' }}>
                                    <div style={{ width: `${aiPct}%`, height: '100%', background: aiPct > 85 ? '#dc2626' : '#8f1d1d' }} />
                                </div>
                            </div>
                            <div style={{ fontSize: 13, color: '#475569' }}>
                                Active Catalogue Products: <strong>{usage.total_products}</strong> · Active Plan: <strong style={{ textTransform: 'uppercase' }}>{org?.plan}</strong>
                                {billingInfo?.plan_expires_at && ` · Valid until ${String(billingInfo.plan_expires_at).slice(0, 10)}`}
                            </div>

                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, paddingTop: 10, borderTop: '1px solid #e2e8f0' }}>
                                <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12 }}>
                                    <strong>Billing Cycle:</strong>
                                    <button type="button" className={`btn ${billingCycle === 'monthly' ? 'btn-primary' : 'btn-secondary'}`} style={{ fontSize: 11, padding: '3px 10px' }} onClick={() => setBillingCycle('monthly')}>Monthly</button>
                                    <button type="button" className={`btn ${billingCycle === 'annual' ? 'btn-primary' : 'btn-secondary'}`} style={{ fontSize: 11, padding: '3px 10px' }} onClick={() => setBillingCycle('annual')}>Annual (2 mo free)</button>
                                </div>
                                <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12 }}>
                                    <strong>Gateway:</strong>
                                    <select className="input" style={{ width: 'auto', fontSize: 12, padding: '4px 8px' }} value={payGateway} onChange={e => setPayGateway(e.target.value)}>
                                        <option value="khalti">Khalti ePayment</option>
                                        <option value="esewa">eSewa</option>
                                        <option value="bank_transfer">Bank Transfer (Manual Approval)</option>
                                    </select>
                                </div>
                            </div>

                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 12 }}>
                                {(billingInfo.plans || []).map(pl => {
                                    const price = billingCycle === 'annual' ? pl.annual_npr : pl.monthly_npr
                                    const isCurrent = org?.plan === pl.id
                                    return (
                                        <div key={pl.id} style={{ border: isCurrent ? '2px solid #8f1d1d' : '1px solid #e2e8f0', borderRadius: 8, padding: 12, background: isCurrent ? '#fffaf9' : '#ffffff' }}>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                                <strong>{pl.name}</strong>
                                                {isCurrent && <span style={{ fontSize: 10, background: '#8f1d1d', color: '#fff', padding: '2px 6px', borderRadius: 6, fontWeight: 700 }}>ACTIVE</span>}
                                            </div>
                                            <div style={{ fontSize: 18, fontWeight: 800, margin: '6px 0', color: '#0f172a' }}>
                                                {price === 0 ? 'Free' : `NPR ${price.toLocaleString('en-IN')}`}
                                                {price > 0 && <span style={{ fontSize: 11, fontWeight: 400, color: '#64748b' }}>/{billingCycle === 'annual' ? 'yr' : 'mo'}</span>}
                                            </div>
                                            <ul style={{ margin: '6px 0 10px', paddingLeft: 16, fontSize: 11, color: '#475569' }}>
                                                {(pl.features || []).map((ft, idx) => <li key={idx}>{ft}</li>)}
                                            </ul>
                                            <button type="button" className="btn btn-primary" style={{ width: '100%', fontSize: 12 }}
                                                disabled={isCurrent || checkingOut === pl.id}
                                                onClick={() => handleSubscribe(pl.id)}>
                                                {isCurrent ? 'Current Plan' : checkingOut === pl.id ? 'Processing…' : `Choose ${pl.name}`}
                                            </button>
                                        </div>
                                    )
                                })}
                            </div>

                            {(billingInfo.history || []).length > 0 && (
                                <div>
                                    <h4 style={{ margin: '8px 0 6px', fontSize: 13 }}>Subscription Billing History</h4>
                                    <table className="detail-table" style={{ width: '100%', fontSize: 12 }}>
                                        <thead><tr><th>Invoice #</th><th>Plan</th><th>Amount</th><th>Gateway</th><th>Status</th><th>Action</th></tr></thead>
                                        <tbody>
                                            {billingInfo.history.map(b => (
                                                <tr key={b.billing_id}>
                                                    <td><strong>{b.billing_number}</strong></td>
                                                    <td style={{ textTransform: 'capitalize' }}>{b.plan} ({b.billing_cycle})</td>
                                                    <td>{b.currency} {Number(b.amount).toLocaleString('en-IN')}</td>
                                                    <td style={{ textTransform: 'uppercase' }}>{b.payment_gateway}</td>
                                                    <td>{b.status}</td>
                                                    <td>
                                                        {b.status === 'pending' && b.payment_gateway !== 'bank_transfer' && (
                                                            <button type="button" className="btn btn-accept" style={{ fontSize: 11, padding: '2px 8px' }}
                                                                onClick={() => handleVerifyBilling(b.billing_id)}>
                                                                Verify &amp; Activate
                                                            </button>
                                                        )}
                                                        {b.status === 'pending' && b.payment_gateway === 'bank_transfer' && (
                                                            <span style={{ fontSize: 11, color: '#b45309' }}>Awaiting Super-Admin</span>
                                                        )}
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </div>
                    )}

                    {!loading && tab === 'audit' && (
                        <div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 10 }}>
                                <div>
                                    <h4 style={{ margin: 0, fontSize: 14 }}>Workspace Audit Log &amp; Tenant Data Export</h4>
                                    <div style={{ fontSize: 12, color: '#64748b' }}>Every mutation across quotations, dispatches, invoices, mill returns &amp; settings is logged per organization.</div>
                                </div>
                                <button type="button" className="btn btn-primary" disabled={exporting} onClick={handleDownloadExport}>
                                    {exporting ? 'Exporting…' : '⬇ Export Full Tenant JSON'}
                                </button>
                            </div>
                            <table className="detail-table" style={{ width: '100%', fontSize: 12 }}>
                                <thead>
                                    <tr><th>Time</th><th>Actor</th><th>Action</th><th>Resource</th><th>Details</th></tr>
                                </thead>
                                <tbody>
                                    {auditLogs.length === 0 ? (
                                        <tr><td colSpan={5} style={{ textAlign: 'center', color: '#94a3b8', padding: '1.25rem' }}>No audit events recorded yet.</td></tr>
                                    ) : auditLogs.map(a => (
                                        <tr key={a.audit_id}>
                                            <td style={{ whiteSpace: 'nowrap' }}>{String(a.created_at).slice(0, 19).replace('T', ' ')}</td>
                                            <td><strong>{a.username || 'system'}</strong></td>
                                            <td><code>{a.action}</code></td>
                                            <td>{a.resource_type}{a.resource_id ? ` #${a.resource_id}` : ''}</td>
                                            <td style={{ fontSize: 11, color: '#475569', maxWidth: 260, wordBreak: 'break-word' }}>
                                                {typeof a.details_json === 'string' ? a.details_json : JSON.stringify(a.details_json || {})}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}

                    {!loading && tab === 'super' && user?.platform_role === 'super_admin' && (
                        <div style={{ overflowX: 'auto' }}>
                            <table className="detail-table" style={{ width: '100%', fontSize: 12 }}>
                                <thead>
                                    <tr><th>ID</th><th>Organization</th><th>Currency / Tax</th><th>Plan</th><th>Members</th><th>AI Usage</th><th>Status</th></tr>
                                </thead>
                                <tbody>
                                    {superOrgs.map(o => (
                                        <tr key={o.organization_id}>
                                            <td>#{o.organization_id}</td>
                                            <td><strong>{o.name}</strong><div style={{ color: '#64748b' }}>{o.slug}</div></td>
                                            <td>{o.currency} · {Number(o.tax_rate).toFixed(1)}% ({o.invoice_prefix})</td>
                                            <td>
                                                <select className="input" style={{ fontSize: 12, padding: '2px 6px' }} value={o.plan}
                                                    onChange={e => handleSuperPatch(o.organization_id, { plan: e.target.value })}>
                                                    <option value="starter">starter</option>
                                                    <option value="growth">growth</option>
                                                    <option value="enterprise">enterprise</option>
                                                </select>
                                            </td>
                                            <td>{o.active_members} / {o.max_users}</td>
                                            <td>{o.ai_messages_used_mo} / {o.max_ai_messages_mo}</td>
                                            <td>
                                                <button type="button" className={`btn ${o.is_active ? 'btn-accept' : 'btn-decline'}`} style={{ fontSize: 11, padding: '2px 8px' }}
                                                    onClick={() => handleSuperPatch(o.organization_id, { is_active: !o.is_active })}>
                                                    {o.is_active ? 'Active' : 'Suspended'}
                                                </button>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </div>
            </div>
        </div>
    )
}
