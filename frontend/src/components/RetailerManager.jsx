import { useCallback, useEffect, useState } from 'react'
import API from '../api'
import TaxInvoiceModal from './TaxInvoiceModal'

// These values must match the DB ENUM for payment_pattern exactly.
// The actual ENUM values visible in the existing data rows are:
//   on_delivery, credit_good, credit_slow
// plus the additional values seen in other parts of the app:
//   partial_advance, cash_advance
const PAYMENT_OPTIONS = [
    'on_delivery',
    'credit_good',
    'credit_slow',
    'partial_advance',
    'cash_advance',
]

// Human-readable labels for each ENUM value shown in the table badges
const PAYMENT_LABELS = {
    on_delivery:     'on_delivery',
    credit_good:     'credit_good',
    credit_slow:     'credit_slow',
    partial_advance: 'partial_advance',
    cash_advance:    'cash_advance',
}

const SEGMENT_OPTIONS  = ['budget', 'mid', 'premium']

const emptyForm = {
    shop_name: '', contact_person: '', phone: '',
    market_location: '', payment_pattern: 'on_delivery',
    preferred_categories: '', preferred_price_segment: 'mid',
    credit_limit: '', credit_days: '30', gst_vat_number: ''
}

export default function RetailerManager({ user }) {
    const [retailers, setRetailers] = useState([])
    const [form, setForm]           = useState(emptyForm)
    const [editing, setEditing]     = useState(null)
    const [error, setError]         = useState('')
    const [success, setSuccess]     = useState('')
    const [loading, setLoading]     = useState(false)
    const [saving, setSaving]       = useState(false)
    const [ledgerModal, setLedgerModal] = useState(null) // { retailer, invoices, payments, summary }
    const [ledgerLoading, setLedgerLoading] = useState(false)
    const [payForm, setPayForm]     = useState({ amount_paid: '', mode: 'bank', invoice_id: '', reference_number: '', notes: '' })
    const [paySaving, setPaySaving] = useState(false)
    const [payError, setPayError]   = useState('')
    const [activeInvoiceId, setActiveInvoiceId] = useState(null)

    const authHeader = useCallback(
        () => ({ 'x-user-id': String(user.user_id), 'x-user-role': user.role }),
        [user.user_id, user.role]
    )

    const load = useCallback(async () => {
        setLoading(true)
        try {
            const res = await API.get('/retailers')
            setRetailers(Array.isArray(res.data) ? res.data : [])
        } catch (e) { setError('Could not load retailers') }
        finally { setLoading(false) }
    }, [])

    useEffect(() => { load() }, [load])

    const handleChange = e => setForm(f => ({ ...f, [e.target.name]: e.target.value }))

    const startEdit = r => {
        setEditing(r.retailer_id)
        setForm({
            shop_name:               r.shop_name || '',
            contact_person:          r.contact_person || '',
            phone:                   r.phone || '',
            market_location:         r.market_location || '',
            payment_pattern:         PAYMENT_OPTIONS.includes(r.payment_pattern)
                                         ? r.payment_pattern
                                         : 'on_delivery',
            preferred_categories:    r.preferred_categories || '',
            preferred_price_segment: r.preferred_price_segment || 'mid',
            credit_limit:            r.credit_limit !== null && r.credit_limit !== undefined ? String(r.credit_limit) : '',
            credit_days:             r.credit_days !== null && r.credit_days !== undefined ? String(r.credit_days) : '30',
            gst_vat_number:          r.gst_vat_number || ''
        })
        setError('')
        setSuccess('')
        window.scrollTo({ top: 0, behavior: 'smooth' })
    }

    const cancelEdit = () => { setEditing(null); setForm(emptyForm); setError(''); setSuccess('') }

    const openLedger = async (retailerId) => {
        setLedgerLoading(true); setPayError('')
        try {
            const res = await API.get(`/retailers/${retailerId}/ledger`)
            setLedgerModal(res.data)
            const bal = Number(res.data?.retailer?.outstanding_balance || 0)
            setPayForm({ amount_paid: bal > 0 ? bal.toFixed(2) : '', mode: 'bank', invoice_id: '', reference_number: '', notes: '' })
        } catch (err) {
            setError(err?.response?.data?.error || 'Could not load retailer ledger')
        } finally {
            setLedgerLoading(false)
        }
    }

    const handleRecordPayment = async (e) => {
        e.preventDefault()
        if (!ledgerModal?.retailer?.retailer_id) return
        if (!payForm.amount_paid || Number(payForm.amount_paid) <= 0) return setPayError('Enter amount > 0')
        setPaySaving(true); setPayError('')
        try {
            await API.post(`/retailers/${ledgerModal.retailer.retailer_id}/payments`, {
                amount_paid: Number(payForm.amount_paid),
                mode: payForm.mode,
                invoice_id: payForm.invoice_id ? Number(payForm.invoice_id) : null,
                reference_number: payForm.reference_number || null,
                notes: payForm.notes || null,
            })
            await Promise.all([openLedger(ledgerModal.retailer.retailer_id), load()])
            setSuccess(`Payment of NPR ${Number(payForm.amount_paid).toLocaleString('en-IN')} recorded`)
        } catch (err) {
            setPayError(err?.response?.data?.error || 'Payment failed')
        } finally {
            setPaySaving(false)
        }
    }

    const handleSubmit = async e => {
        e.preventDefault()
        setError('')
        setSuccess('')
        if (!form.shop_name.trim()) return setError('Shop name is required')
        setSaving(true)
        try {
            if (editing) {
                await API.put(`/retailers/${editing}`, form, { headers: authHeader() })
                setSuccess(`"${form.shop_name}" updated`)
                setEditing(null)
            } else {
                await API.post('/retailers', form, { headers: authHeader() })
                setSuccess(`"${form.shop_name}" added`)
            }
            setForm(emptyForm)
            load()
        } catch (e) { setError(e?.response?.data?.error || 'Save failed') }
        finally { setSaving(false) }
    }

    const Field = ({ label, name, type = 'text', options }) => (
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '.04em' }}>{label}</span>
            {options
                ? <select name={name} value={form[name]} onChange={handleChange} className="input" style={{ minWidth: 140 }}>
                    {options.map(o => <option key={o} value={o}>{PAYMENT_LABELS[o] || o}</option>)}
                  </select>
                : <input name={name} type={type} value={form[name]} onChange={handleChange} className="input" />}
        </label>
    )

    const paymentBadgeStyle = (pattern) => {
        const map = {
            on_delivery:     { bg: '#dcfce7', color: '#166534' },
            credit_good:     { bg: '#fef9c3', color: '#854d0e' },
            credit_slow:     { bg: '#fee2e2', color: '#991b1b' },
            partial_advance: { bg: '#e0f2fe', color: '#075985' },
            cash_advance:    { bg: '#f3e8ff', color: '#6b21a8' },
        }
        return map[pattern] || { bg: '#f3f4f6', color: '#374151' }
    }

    return (
        <div style={{ maxWidth: 1100, margin: '0 auto', padding: '0 1rem 2rem' }}>
            <h2 style={{ marginBottom: '1.2rem' }}>Retailer Management</h2>

            {/* ── Form ── */}
            <section className="card" style={{ marginBottom: '2rem' }}>
                <h3 style={{ marginBottom: '1rem' }}>{editing ? 'Edit Retailer' : 'Add New Retailer'}</h3>
                <form onSubmit={handleSubmit}>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: '1rem', marginBottom: '1rem' }}>
                        <Field label="Shop Name *" name="shop_name" />
                        <Field label="Contact Person" name="contact_person" />
                        <Field label="Phone" name="phone" />
                        <Field label="Market / Location" name="market_location" />
                        <Field label="Payment Pattern" name="payment_pattern" options={PAYMENT_OPTIONS} />
                        <Field label="Preferred Categories" name="preferred_categories" />
                        <Field label="Price Segment" name="preferred_price_segment" options={SEGMENT_OPTIONS} />
                        <Field label="Credit Limit (NPR)" name="credit_limit" type="number" />
                        <Field label="Credit Terms (Days)" name="credit_days" type="number" />
                        <Field label="GST / VAT Number" name="gst_vat_number" />
                    </div>
                    {error   && <p style={{ color: 'var(--color-error)',   marginBottom: '.6rem', fontSize: 14 }}>{error}</p>}
                    {success && <p style={{ color: 'var(--color-success)', marginBottom: '.6rem', fontSize: 14 }}>✓ {success}</p>}
                    <div style={{ display: 'flex', gap: '.8rem' }}>
                        <button type="submit" className="btn btn-primary" disabled={saving}>
                            {saving ? 'Saving...' : editing ? 'Save Changes' : 'Add Retailer'}
                        </button>
                        {editing && <button type="button" className="btn btn-secondary" onClick={cancelEdit}>Cancel</button>}
                    </div>
                </form>
            </section>

            {/* ── Table ── */}
            <section>
                <h3 style={{ marginBottom: '1rem' }}>All Retailers ({retailers.length})</h3>
                {loading
                    ? <p style={{ color: 'var(--color-text-muted)' }}>Loading...</p>
                    : retailers.length === 0
                        ? <p style={{ color: 'var(--color-text-muted)' }}>No retailers yet — add one above.</p>
                        : <div style={{ overflowX: 'auto' }}>
                            <table style={{ width: '100%', fontSize: 13, borderCollapse: 'collapse' }}>
                                <thead>
                                    <tr style={{ background: 'var(--color-surface-offset)', textAlign: 'left' }}>
                                        {['Shop','Contact','Phone','Location','Payment','Credit Terms / Limit','Balance',''].map(h =>
                                            <th key={h} style={{ padding: '7px 10px', whiteSpace: 'nowrap' }}>{h}</th>
                                        )}
                                    </tr>
                                </thead>
                                <tbody>
                                    {retailers.map(r => {
                                        const badge = paymentBadgeStyle(r.payment_pattern)
                                        const bal = Number(r.outstanding_balance || 0)
                                        const lim = r.credit_limit !== null && r.credit_limit !== undefined ? Number(r.credit_limit) : null
                                        const overLimit = lim !== null && lim > 0 && bal > lim
                                        return (
                                            <tr key={r.retailer_id} style={{ borderBottom: '1px solid var(--color-border)' }}>
                                                <td style={{ padding: '7px 10px', fontWeight: 600 }}>
                                                    <div>{r.shop_name}</div>
                                                    {r.gst_vat_number && <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>GST/VAT: {r.gst_vat_number}</div>}
                                                </td>
                                                <td style={{ padding: '7px 10px' }}>{r.contact_person || '-'}</td>
                                                <td style={{ padding: '7px 10px' }}>{r.phone || '-'}</td>
                                                <td style={{ padding: '7px 10px' }}>{r.market_location || '-'}</td>
                                                <td style={{ padding: '7px 10px' }}>
                                                    <span style={{ background: badge.bg, color: badge.color, borderRadius: 10, padding: '2px 8px', fontSize: 12, fontWeight: 600 }}>
                                                        {r.payment_pattern}
                                                    </span>
                                                </td>
                                                <td style={{ padding: '7px 10px', fontSize: 12 }}>
                                                    <div>{r.credit_days || 30}d terms</div>
                                                    <div style={{ color: 'var(--color-text-muted)' }}>
                                                        {lim !== null ? `Limit: NPR ${lim.toLocaleString('en-IN')}` : 'No limit set'}
                                                    </div>
                                                </td>
                                                <td style={{ padding: '7px 10px', color: overLimit ? '#b91c1c' : (bal > 0 ? 'var(--color-error)' : 'inherit'), fontWeight: bal > 0 ? 700 : 400 }}>
                                                    NPR {bal.toLocaleString('en-IN')}
                                                    {overLimit && <div style={{ fontSize: 10, color: '#b91c1c' }}>OVER LIMIT</div>}
                                                </td>
                                                <td style={{ padding: '7px 10px', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                                    <button className="btn btn-primary" style={{ fontSize: 12, padding: '3px 10px' }} onClick={() => openLedger(r.retailer_id)}>
                                                        Ledger / Pay
                                                    </button>
                                                    <button className="btn btn-secondary" style={{ fontSize: 12, padding: '3px 10px' }} onClick={() => startEdit(r)}>Edit</button>
                                                </td>
                                            </tr>
                                        )
                                    })}
                                </tbody>
                            </table>
                          </div>
                }
            </section>

            {/* ── Retailer Ledger & Payment Reconciliation Modal ── */}
            {(ledgerLoading || ledgerModal) && (
                <div className="kt-modal-overlay" onClick={() => setLedgerModal(null)}>
                    <div className="kt-modal" style={{ maxWidth: 820, width: '95%' }} onClick={e => e.stopPropagation()}>
                        <div className="kt-modal-header">
                            <h3>Ledger & Payment Reconciliation — {ledgerModal?.retailer?.shop_name || 'Loading…'}</h3>
                            <button className="kt-modal-close" onClick={() => setLedgerModal(null)}>✕</button>
                        </div>
                        <div className="kt-modal-body" style={{ padding: '1.25rem' }}>
                            {ledgerLoading && !ledgerModal && <p>Loading ledger…</p>}
                            {ledgerModal && (
                                <div>
                                    {/* Summary */}
                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, marginBottom: 14 }}>
                                        <div style={{ background: '#fef2f2', padding: 10, borderRadius: 8 }}>
                                            <div style={{ fontSize: 11, color: '#991b1b', fontWeight: 700 }}>OUTSTANDING</div>
                                            <div style={{ fontSize: 17, fontWeight: 700, color: '#b91c1c' }}>NPR {Number(ledgerModal.summary.outstanding_balance).toLocaleString('en-IN')}</div>
                                        </div>
                                        <div style={{ background: '#f8fafc', padding: 10, borderRadius: 8 }}>
                                            <div style={{ fontSize: 11, color: '#475569', fontWeight: 700 }}>TOTAL INVOICED</div>
                                            <div style={{ fontSize: 17, fontWeight: 700 }}>NPR {Number(ledgerModal.summary.total_invoiced).toLocaleString('en-IN')}</div>
                                        </div>
                                        <div style={{ background: '#f0fdf4', padding: 10, borderRadius: 8 }}>
                                            <div style={{ fontSize: 11, color: '#166534', fontWeight: 700 }}>TOTAL COLLECTED</div>
                                            <div style={{ fontSize: 17, fontWeight: 700, color: '#15803d' }}>NPR {Number(ledgerModal.summary.total_paid).toLocaleString('en-IN')}</div>
                                        </div>
                                        <div style={{ background: '#fff7ed', padding: 10, borderRadius: 8 }}>
                                            <div style={{ fontSize: 11, color: '#9a3412', fontWeight: 700 }}>OVERDUE</div>
                                            <div style={{ fontSize: 17, fontWeight: 700, color: '#c2410c' }}>NPR {Number(ledgerModal.summary.overdue_amount).toLocaleString('en-IN')}</div>
                                        </div>
                                    </div>

                                    {/* Collect Payment Form */}
                                    <form onSubmit={handleRecordPayment} style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 8, padding: '10px 12px', marginBottom: 14 }}>
                                        <div style={{ fontSize: 12, fontWeight: 700, color: '#166534', marginBottom: 8 }}>Record Payment (Auto-FIFO or Specific Invoice)</div>
                                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 8 }}>
                                            <input type="number" step="0.01" min="0.01" className="input" placeholder="Amount (NPR) *"
                                                value={payForm.amount_paid} onChange={e => setPayForm(f => ({ ...f, amount_paid: e.target.value }))} required />
                                            <select className="input" value={payForm.mode} onChange={e => setPayForm(f => ({ ...f, mode: e.target.value }))}>
                                                <option value="bank">Bank Transfer</option>
                                                <option value="cash">Cash</option>
                                                <option value="upi">UPI / QR</option>
                                                <option value="cheque">Cheque</option>
                                                <option value="mixed">Mixed</option>
                                            </select>
                                            <select className="input" value={payForm.invoice_id} onChange={e => setPayForm(f => ({ ...f, invoice_id: e.target.value }))}>
                                                <option value="">Auto-FIFO Oldest Invoices</option>
                                                {(ledgerModal.invoices || []).filter(i => i.status !== 'paid').map(i => (
                                                    <option key={i.invoice_id} value={i.invoice_id}>
                                                        {i.invoice_number} (Due: NPR {Number(i.balance_due).toFixed(0)})
                                                    </option>
                                                ))}
                                            </select>
                                            <input className="input" placeholder="UTR / Cheque / Ref #"
                                                value={payForm.reference_number} onChange={e => setPayForm(f => ({ ...f, reference_number: e.target.value }))} />
                                        </div>
                                        {payError && <div style={{ color: '#b91c1c', fontSize: 12, marginTop: 6 }}>{payError}</div>}
                                        <div style={{ marginTop: 8 }}>
                                            <button type="submit" className="btn btn-primary" disabled={paySaving} style={{ fontSize: 12, padding: '5px 14px' }}>
                                                {paySaving ? 'Recording…' : 'Collect Payment'}
                                            </button>
                                        </div>
                                    </form>

                                    {/* Invoices Table */}
                                    <h4 style={{ margin: '10px 0 6px', fontSize: 13 }}>Invoices ({ledgerModal.invoices?.length || 0})</h4>
                                    {(!ledgerModal.invoices || ledgerModal.invoices.length === 0) ? (
                                        <p style={{ fontSize: 12, color: '#64748b' }}>No formal invoices generated yet for this retailer.</p>
                                    ) : (
                                        <table className="detail-table" style={{ width: '100%', fontSize: 12, marginBottom: 14 }}>
                                            <thead><tr><th>Invoice #</th><th>Date</th><th>Due</th><th>Total</th><th>Paid</th><th>Due Bal</th><th>Status</th><th></th></tr></thead>
                                            <tbody>
                                                {ledgerModal.invoices.map(inv => (
                                                    <tr key={inv.invoice_id}>
                                                        <td style={{ fontWeight: 700 }}>{inv.invoice_number}</td>
                                                        <td>{String(inv.invoice_date).slice(0, 10)}</td>
                                                        <td>{String(inv.due_date).slice(0, 10)}</td>
                                                        <td>NPR {Number(inv.total_amount).toFixed(2)}</td>
                                                        <td style={{ color: '#15803d' }}>NPR {Number(inv.amount_paid).toFixed(2)}</td>
                                                        <td style={{ fontWeight: 700, color: Number(inv.balance_due) > 0 ? '#b91c1c' : '#15803d' }}>NPR {Number(inv.balance_due).toFixed(2)}</td>
                                                        <td style={{ textTransform: 'uppercase', fontWeight: 700 }}>{inv.effective_status}</td>
                                                        <td>
                                                            <button type="button" className="btn btn-secondary" style={{ fontSize: 11, padding: '2px 8px' }}
                                                                onClick={() => setActiveInvoiceId(inv.invoice_id)}>
                                                                🧾 View
                                                            </button>
                                                        </td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    )}

                                    {/* Recent Payments */}
                                    {(ledgerModal.payments || []).length > 0 && (
                                        <div>
                                            <h4 style={{ margin: '10px 0 6px', fontSize: 13 }}>Payment History ({ledgerModal.payments.length})</h4>
                                            <table className="detail-table" style={{ width: '100%', fontSize: 12 }}>
                                                <thead><tr><th>Date</th><th>Invoice</th><th>Mode</th><th>Ref #</th><th style={{ textAlign: 'right' }}>Amount</th></tr></thead>
                                                <tbody>
                                                    {ledgerModal.payments.map(p => (
                                                        <tr key={p.payment_id}>
                                                            <td>{String(p.payment_date).slice(0, 10)}</td>
                                                            <td>{p.invoice_number || '—'}</td>
                                                            <td style={{ textTransform: 'uppercase' }}>{p.mode}</td>
                                                            <td>{p.reference_number || '—'}</td>
                                                            <td style={{ textAlign: 'right', fontWeight: 700, color: '#15803d' }}>NPR {Number(p.amount_paid).toFixed(2)}</td>
                                                        </tr>
                                                    ))}
                                                </tbody>
                                            </table>
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            )}

            <TaxInvoiceModal
                invoiceId={activeInvoiceId}
                onClose={() => setActiveInvoiceId(null)}
                onPaid={() => {
                    load()
                    if (ledgerModal?.retailer?.retailer_id) openLedger(ledgerModal.retailer.retailer_id)
                }}
            />
        </div>
    )
}
