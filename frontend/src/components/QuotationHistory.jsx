/**
 * QuotationHistory.jsx
 * Dealer view: "My Quotations" heading, dealer theme, Download PDF button.
 * Admin view: "Quotation Requests" heading, full status controls (unchanged logic).
 * Logic (API, status lifecycle, WhatsApp) fully preserved.
 */
import React, { useCallback, useEffect, useState } from 'react'
import API from '../api'
import { useLiveSync } from '../utils/portalSync'
import TaxInvoiceModal from './TaxInvoiceModal'

const STATUS_COLORS = {
    draft:    { bg: '#1e3a5f44', color: '#93c5fd', border: '#3b82f655' },
    sent:     { bg: '#1e3a5f44', color: '#60a5fa', border: '#2563eb55' },
    pending:  { bg: '#78350f44', color: '#fbbf24', border: '#f59e0b55' },
    accepted: { bg: '#06524444', color: '#34d399', border: '#10b98155' },
    declined: { bg: '#7f1d1d44', color: '#f87171', border: '#ef444455' },
}

const BADGE_CLASS = {
    draft:    'kt-badge kt-badge-draft',
    pending:  'kt-badge kt-badge-pending',
    sent:     'kt-badge kt-badge-sent',
    accepted: 'kt-badge kt-badge-accepted',
    declined: 'kt-badge kt-badge-declined',
}

// ── PDF download helper ───────────────────────────────────────────────────────
function downloadPDF(q, detail) {
    const lines = (detail?.items || []).map(i =>
        `  ${i.product_name}  x${i.quantity} m  @ NPR ${Number(i.unit_price_at_time ?? i.unit_price ?? 0).toFixed(2)}  = NPR ${Number(i.line_total).toFixed(2)}`
    ).join('\n')
    const total = Number(q.total_amount ?? q.grand_total ?? 0).toFixed(2)
    const text = [
        'KT IMPEX — QUOTATION',
        '='.repeat(40),
        `Quotation : ${q.quotation_number || '#' + q.quotation_id}`,
        `Customer  : ${q.customer_name}`,
        q.contact_phone ? `Phone     : ${q.contact_phone}` : '',
        `Status    : ${q.status}`,
        `Date      : ${q.created_at?.slice(0, 10) || ''}`,
        '',
        'LINE ITEMS',
        '-'.repeat(40),
        lines,
        '-'.repeat(40),
        `TOTAL     : NPR ${total}`,
        '',
        'KT Impex, Birgunj, Nepal',
    ].filter(Boolean).join('\n')

    const blob = new Blob([text], { type: 'text/plain' })
    const url  = URL.createObjectURL(blob)
    const a    = document.createElement('a')
    a.href     = url
    a.download = `${q.quotation_number || 'quotation-' + q.quotation_id}.txt`
    a.click()
    URL.revokeObjectURL(url)
}

export default function QuotationHistory({ user }) {
    const [quotations, setQuotations] = useState([])
    const [loading, setLoading]       = useState(true)
    const [selected, setSelected]     = useState(null)
    const [detail, setDetail]         = useState(null)
    const [declineId, setDeclineId]   = useState(null)
    const [reason, setReason]         = useState('')
    const [toast, setToast]           = useState(null)
    const [dlLoading, setDlLoading]   = useState(null)  // quotation_id being downloaded
    const [statusFilter, setStatusFilter] = useState('all')
    const [dispatchModal, setDispatchModal] = useState(null) // quotation row
    const [dispatchForm, setDispatchForm]   = useState({
        order_status: 'dispatched',
        transporter_name: '',
        lr_number: '',
        vehicle_number: '',
        driver_name: '',
        bale_count: '',
        freight_charges: '0',
        dispatch_date: new Date().toISOString().slice(0, 10),
        expected_delivery: '',
        delivery_status: 'in_transit',
        is_partial: false,
        dispatched_meters: '',
        roll_codes: '',
        notes: '',
    })
    const [dispatchSaving, setDispatchSaving] = useState(false)
    const [activeInvoiceId, setActiveInvoiceId] = useState(null)

    const isAdmin = user?.role === 'admin' || user?.role === 'owner'

    const showToast = (msg, type) => {
        setToast({ msg, type })
        setTimeout(() => setToast(null), 3500)
    }

    const load = useCallback(() => {
        setLoading(true)
        API.get('/quotations', { params: { user_id: user.user_id } })
            .then(r => setQuotations(Array.isArray(r.data) ? r.data : []))
            .catch(() => showToast('Failed to load quotations.', 'error'))
            .finally(() => setLoading(false))
    }, [user.user_id])

    useEffect(() => { load() }, [load])
    useLiveSync(load)

    const viewDetail = async (id) => {
        if (selected === id) { setSelected(null); setDetail(null); return }
        try {
            const res = await API.get(`/quotations/${id}`)
            setDetail(res.data)
            setSelected(id)
        } catch {
            showToast('Failed to load detail.', 'error')
        }
    }

    const handleDownload = async (q) => {
        setDlLoading(q.quotation_id)
        try {
            const res = await API.get(`/quotations/${q.quotation_id}`)
            downloadPDF(q, res.data)
        } catch {
            showToast('Could not load quotation detail for download.', 'error')
        }
        setDlLoading(null)
    }

    const updateStatus = async (id, status, decline_reason = '') => {
        try {
            await API.patch(`/quotations/${id}/status`,
                { status, decline_reason },
                { headers: { 'x-user-id': String(user.user_id) } }
            )
            showToast(
                status === 'sent'
                    ? `Quotation #${id} marked sent — WhatsApp notification fired! 📱`
                    : `Quotation #${id} marked ${status}.`,
                'success'
            )
            setDeclineId(null)
            load()
        } catch (err) {
            showToast(err?.response?.data?.error || 'Update failed.', 'error')
        }
    }

    const openDispatchModal = async (q) => {
        let orderId = q.order_id
        if (!orderId) {
            try {
                const res = await API.post(`/orders/from-quotation/${q.quotation_id}`)
                orderId = res.data?.order?.order_id
            } catch (err) {
                return showToast(err?.response?.data?.error || 'Could not initialize order.', 'error')
            }
        }
        setDispatchForm({
            order_status: q.order_status || 'dispatched',
            transporter_name: q.transporter_name || '',
            lr_number: q.lr_number || '',
            vehicle_number: q.vehicle_number || '',
            driver_name: '',
            bale_count: '',
            freight_charges: '0',
            dispatch_date: new Date().toISOString().slice(0, 10),
            expected_delivery: '',
            delivery_status: q.delivery_status || 'in_transit',
            is_partial: false,
            dispatched_meters: '',
            roll_codes: '',
            notes: '',
        })
        setDispatchModal({ ...q, order_id: orderId })
    }

    const handleSaveDispatch = async (e) => {
        e.preventDefault()
        if (!dispatchModal?.order_id) return
        setDispatchSaving(true)
        try {
            await API.patch(`/orders/${dispatchModal.order_id}/status`, {
                status: dispatchForm.order_status,
            })
            if (dispatchForm.transporter_name || dispatchForm.lr_number || dispatchForm.vehicle_number || dispatchForm.delivery_status || dispatchForm.is_partial) {
                await API.post(`/orders/${dispatchModal.order_id}/dispatch`, {
                    transporter_name: dispatchForm.transporter_name,
                    lr_number: dispatchForm.lr_number,
                    vehicle_number: dispatchForm.vehicle_number,
                    driver_name: dispatchForm.driver_name,
                    bale_count: dispatchForm.bale_count || null,
                    freight_charges: dispatchForm.freight_charges || 0,
                    is_partial: Boolean(dispatchForm.is_partial),
                    dispatched_meters: dispatchForm.dispatched_meters !== '' ? Number(dispatchForm.dispatched_meters) : null,
                    roll_codes: dispatchForm.roll_codes || null,
                    dispatch_date: dispatchForm.dispatch_date,
                    expected_delivery: dispatchForm.expected_delivery || null,
                    delivery_status: dispatchForm.delivery_status,
                    notes: dispatchForm.notes,
                })
            }
            showToast(`Order & dispatch updated for ${dispatchModal.quotation_number || '#' + dispatchModal.quotation_id}`, 'success')
            setDispatchModal(null)
            load()
        } catch (err) {
            showToast(err?.response?.data?.error || 'Could not update dispatch.', 'error')
        } finally {
            setDispatchSaving(false)
        }
    }

    const handleOpenOrCreateInvoice = async (q) => {
        if (q.invoice_id) {
            setActiveInvoiceId(q.invoice_id)
            return
        }
        try {
            const res = await API.post('/invoices', { quotation_id: q.quotation_id })
            const invId = res.data?.invoice?.invoice_id
            if (invId) {
                showToast(`Tax Invoice ${res.data.invoice.invoice_number} generated!`, 'success')
                setActiveInvoiceId(invId)
                load()
            }
        } catch (err) {
            showToast(err?.response?.data?.error || 'Could not generate invoice.', 'error')
        }
    }

    if (loading) return (
        <div className={isAdmin ? 'card' : 'kt-card'}>
            <p style={{ textAlign: 'center', padding: '40px 0', color: isAdmin ? '#94a3b8' : 'var(--kt-text-muted)' }}>Loading quotations…</p>
        </div>
    )

    // ── Admin view (Upgraded with Order Fulfillment, Dispatch LR & Tax Invoice) ──
    if (isAdmin) {
        const filteredQuotations = quotations.filter(q => {
            if (statusFilter === 'pending') return q.status === 'draft' || q.status === 'pending' || q.status === 'sent'
            if (statusFilter === 'accepted') return q.status === 'accepted'
            if (statusFilter === 'declined') return q.status === 'declined'
            return true
        })

        return (
        <div className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
                <h2 style={{ margin: 0 }}>Quotation Requests & Order Fulfillment</h2>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {[
                        ['all', `All (${quotations.length})`],
                        ['pending', 'Pending / Sent'],
                        ['accepted', 'Accepted / Orders'],
                        ['declined', 'Declined'],
                    ].map(([key, label]) => (
                        <button
                            key={key}
                            type="button"
                            className={`btn ${statusFilter === key ? 'btn-primary' : 'btn-secondary'}`}
                            style={{ fontSize: 12, padding: '4px 12px' }}
                            onClick={() => setStatusFilter(key)}
                        >
                            {label}
                        </button>
                    ))}
                </div>
            </div>
            {toast && <div className={`toast toast-${toast.type}`}>{toast.msg}</div>}
            <div style={{ overflowX: 'auto' }}>
                <table className="quotation-table">
                    <thead>
                        <tr>
                            <th>#</th><th>Customer</th><th>Phone</th><th>Total</th>
                            <th>Status</th><th>Fulfillment / Invoice</th><th>Created</th><th>Actions</th>
                        </tr>
                    </thead>
                    <tbody>
                        {filteredQuotations.map(q => {
                            const sc = STATUS_COLORS[q.status] || STATUS_COLORS.pending
                            const isDraft = q.status === 'draft' || q.status === 'pending'
                            return (
                                <React.Fragment key={q.quotation_id}>
                                    <tr>
                                        <td>#{q.quotation_number || q.quotation_id}</td>
                                        <td>{q.customer_name}</td>
                                        <td style={{ fontSize: 12 }}>
                                            {q.contact_phone
                                                ? <span title="WhatsApp enabled">📱 {q.contact_phone}</span>
                                                : <span style={{ color: '#64748b' }}>—</span>}
                                        </td>
                                        <td>NPR {Number(q.total_amount ?? q.grand_total ?? 0).toFixed(2)}</td>
                                        <td>
                                            <span style={{ background: sc.bg, color: sc.color, border: `1px solid ${sc.border}`, borderRadius: 6, padding: '2px 10px', fontSize: 12, fontWeight: 600 }}>
                                                {q.status}
                                            </span>
                                        </td>
                                        <td style={{ fontSize: 12 }}>
                                            {q.status === 'accepted' ? (
                                                <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                                                    <span>
                                                        <strong>{q.order_number || 'Order pending'}</strong>
                                                        {q.order_status && ` · ${q.order_status}`}
                                                    </span>
                                                    {q.delivery_status && (
                                                        <span style={{ color: '#475569' }}>
                                                            🚚 {q.delivery_status}{q.lr_number ? ` (LR: ${q.lr_number})` : ''}
                                                        </span>
                                                    )}
                                                    {q.invoice_number ? (
                                                        <span style={{ color: q.invoice_status === 'paid' ? '#15803d' : '#b45309', fontWeight: 600 }}>
                                                            🧾 {q.invoice_number} ({q.invoice_status})
                                                        </span>
                                                    ) : (
                                                        <span style={{ color: '#94a3b8' }}>Not invoiced</span>
                                                    )}
                                                </div>
                                            ) : (
                                                <span style={{ color: '#94a3b8' }}>—</span>
                                            )}
                                        </td>
                                        <td>{q.created_at?.slice(0, 10)}</td>
                                        <td style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                            <button className="btn btn-danger" onClick={() => viewDetail(q.quotation_id)}>
                                                {selected === q.quotation_id ? 'Close' : 'View'}
                                            </button>
                                            {isDraft && (
                                                <>
                                                    <button className="btn btn-accept" title={q.contact_phone ? 'Mark sent & notify via WhatsApp' : 'Mark sent (no phone)'}
                                                        onClick={() => updateStatus(q.quotation_id, 'sent')}>📱 Send</button>
                                                    <button className="btn btn-decline" onClick={() => { setDeclineId(q.quotation_id); setReason('') }}>Decline</button>
                                                </>
                                            )}
                                            {q.status === 'sent' && (
                                                <>
                                                    <button className="btn btn-accept" onClick={() => updateStatus(q.quotation_id, 'accepted')}>Accept</button>
                                                    <button className="btn btn-decline" onClick={() => { setDeclineId(q.quotation_id); setReason('') }}>Decline</button>
                                                </>
                                            )}
                                            {q.status === 'accepted' && (
                                                <>
                                                    <button className="btn btn-primary" style={{ fontSize: 12, padding: '4px 10px' }} onClick={() => openDispatchModal(q)}>
                                                        🚚 {q.dispatch_id ? 'Dispatch' : 'Pack & Dispatch'}
                                                    </button>
                                                    <button className="btn btn-secondary" style={{ fontSize: 12, padding: '4px 10px' }} onClick={() => handleOpenOrCreateInvoice(q)}>
                                                        🧾 {q.invoice_id ? 'Invoice' : 'Generate Invoice'}
                                                    </button>
                                                </>
                                            )}
                                            {(q.status === 'accepted' || q.status === 'declined') && (
                                                <button className="btn btn-reset" onClick={() => updateStatus(q.quotation_id, 'draft')}>Reset</button>
                                            )}
                                        </td>
                                    </tr>
                                    {declineId === q.quotation_id && (
                                        <tr><td colSpan={8}>
                                            <div className="decline-box">
                                                <p className="decline-label">Reason for declining #{q.quotation_id}:</p>
                                                <textarea value={reason} onChange={e => setReason(e.target.value)} rows={2} placeholder="Enter reason…" className="decline-textarea" />
                                                <div className="decline-actions">
                                                    <button className="btn btn-danger" disabled={!reason.trim()} onClick={() => updateStatus(q.quotation_id, 'declined', reason)}>Confirm Decline</button>
                                                    <button className="btn" onClick={() => setDeclineId(null)}>Cancel</button>
                                                </div>
                                            </div>
                                        </td></tr>
                                    )}
                                    {selected === q.quotation_id && detail && (
                                        <tr><td colSpan={8}>
                                            <div className="detail-box">
                                                <h3>Line Items — {detail.quotation_number || `#${detail.quotation_id}`}</h3>
                                                <p style={{ fontSize: 12, color: '#94a3b8', marginBottom: 8 }}>
                                                    Customer: {detail.customer_name}{detail.contact_phone && ` · 📱 ${detail.contact_phone}`}
                                                </p>
                                                {detail.decline_reason && <p style={{ color: '#f87171', marginBottom: 8 }}>Reason: {detail.decline_reason}</p>}
                                                <table className="detail-table">
                                                    <thead><tr><th>Product</th><th>Qty</th><th>Unit Price</th><th>Line Total</th></tr></thead>
                                                    <tbody>
                                                        {(detail.items || []).map((item, i) => (
                                                            <tr key={i}>
                                                                <td>{item.product_name}</td>
                                                                <td>{item.quantity}</td>
                                                                <td>NPR {Number(item.unit_price_at_time ?? item.unit_price ?? 0).toFixed(2)}</td>
                                                                <td>NPR {Number(item.line_total).toFixed(2)}</td>
                                                            </tr>
                                                        ))}
                                                    </tbody>
                                                </table>
                                            </div>
                                        </td></tr>
                                    )}
                                </React.Fragment>
                            )
                        })}
                    </tbody>
                </table>
            </div>
            {filteredQuotations.length === 0 && <p style={{ color: '#94a3b8', textAlign: 'center', padding: '20px' }}>No quotations matching filter.</p>}

            {/* Dispatch / Bilty Modal */}
            {dispatchModal && (
                <div className="kt-modal-overlay" onClick={() => setDispatchModal(null)}>
                    <div className="kt-modal" style={{ maxWidth: 600, width: '95%' }} onClick={e => e.stopPropagation()}>
                        <div className="kt-modal-header">
                            <h3>Order Fulfillment & Dispatch — {dispatchModal.quotation_number || `#${dispatchModal.quotation_id}`}</h3>
                            <button className="kt-modal-close" onClick={() => setDispatchModal(null)}>✕</button>
                        </div>
                        <form onSubmit={handleSaveDispatch}>
                            <div className="kt-modal-body" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, padding: '1rem 1.25rem' }}>
                                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                                    <span>Order Status</span>
                                    <select className="input" value={dispatchForm.order_status}
                                        onChange={e => setDispatchForm(f => ({ ...f, order_status: e.target.value }))}>
                                        <option value="confirmed">Confirmed</option>
                                        <option value="processing">Processing</option>
                                        <option value="packed">Packed (Bales Ready)</option>
                                        <option value="partially_dispatched">Partially Dispatched (Backorder)</option>
                                        <option value="dispatched">Dispatched</option>
                                        <option value="delivered">Delivered</option>
                                    </select>
                                </label>
                                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                                    <span>Delivery Status</span>
                                    <select className="input" value={dispatchForm.delivery_status}
                                        onChange={e => setDispatchForm(f => ({ ...f, delivery_status: e.target.value }))}>
                                        <option value="preparing">Preparing</option>
                                        <option value="in_transit">In Transit</option>
                                        <option value="out_for_delivery">Out for Delivery</option>
                                        <option value="delivered">Delivered</option>
                                        <option value="returned">Returned</option>
                                    </select>
                                </label>
                                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                                    <span>Transporter / Transport Co.</span>
                                    <input className="input" value={dispatchForm.transporter_name}
                                        onChange={e => setDispatchForm(f => ({ ...f, transporter_name: e.target.value }))}
                                        placeholder="e.g. Birgunj Transport" />
                                </label>
                                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                                    <span>LR / Bilty Number</span>
                                    <input className="input" value={dispatchForm.lr_number}
                                        onChange={e => setDispatchForm(f => ({ ...f, lr_number: e.target.value }))}
                                        placeholder="e.g. LR-88421" />
                                </label>
                                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                                    <span>Vehicle Number</span>
                                    <input className="input" value={dispatchForm.vehicle_number}
                                        onChange={e => setDispatchForm(f => ({ ...f, vehicle_number: e.target.value }))}
                                        placeholder="e.g. Na 4 Kha 1234" />
                                </label>
                                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                                    <span>Bales / Parcels Count</span>
                                    <input className="input" type="number" min="1" value={dispatchForm.bale_count}
                                        onChange={e => setDispatchForm(f => ({ ...f, bale_count: e.target.value }))}
                                        placeholder="e.g. 3" />
                                </label>
                                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                                    <span>Dispatch Date</span>
                                    <input className="input" type="date" value={dispatchForm.dispatch_date}
                                        onChange={e => setDispatchForm(f => ({ ...f, dispatch_date: e.target.value }))} />
                                </label>
                                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                                    <span>Expected Delivery</span>
                                    <input className="input" type="date" value={dispatchForm.expected_delivery}
                                        onChange={e => setDispatchForm(f => ({ ...f, expected_delivery: e.target.value }))} />
                                </label>
                                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                                    <span>Dispatched Meters (this leg)</span>
                                    <input className="input" type="number" step="0.01" min="0" value={dispatchForm.dispatched_meters}
                                        onChange={e => setDispatchForm(f => ({ ...f, dispatched_meters: e.target.value }))}
                                        placeholder="e.g. 40" />
                                </label>
                                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                                    <span>Roll Codes Shipped</span>
                                    <input className="input" value={dispatchForm.roll_codes}
                                        onChange={e => setDispatchForm(f => ({ ...f, roll_codes: e.target.value }))}
                                        placeholder="e.g. T-101, T-102" />
                                </label>
                                <label style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, padding: '6px 8px', background: '#fff7ed', borderRadius: 6, border: '1px solid #fed7aa' }}>
                                    <input type="checkbox" checked={dispatchForm.is_partial}
                                        onChange={e => setDispatchForm(f => ({ ...f, is_partial: e.target.checked, order_status: e.target.checked ? 'partially_dispatched' : f.order_status }))} />
                                    <span><strong>Partial Dispatch / Split Shipment</strong> — append a new dispatch leg and keep remaining meters as backorder</span>
                                </label>
                                <label style={{ gridColumn: '1 / -1', display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                                    <span>Dispatch Notes</span>
                                    <input className="input" value={dispatchForm.notes}
                                        onChange={e => setDispatchForm(f => ({ ...f, notes: e.target.value }))}
                                        placeholder="Optional driver phone, freight terms, packing remarks" />
                                </label>
                            </div>
                            <div className="kt-modal-footer">
                                <button type="button" className="btn btn-secondary" onClick={() => setDispatchModal(null)}>Cancel</button>
                                <button type="submit" className="btn btn-primary" disabled={dispatchSaving}>
                                    {dispatchSaving ? 'Saving…' : 'Save Order & Dispatch'}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            <TaxInvoiceModal
                invoiceId={activeInvoiceId}
                onClose={() => setActiveInvoiceId(null)}
                onPaid={load}
            />
        </div>
    )
    }

    // ── Dealer view (new themed UI) ───────────────────────────────────────────
    return (
        <div className="kt-card">
            <h2 style={{ color: 'var(--kt-primary)', marginTop: 0, marginBottom: 6 }}>My Quotations</h2>
            <p style={{ color: 'var(--kt-text-muted)', fontSize: 13, marginBottom: 20 }}>
                All quotations you have submitted. Download any as a text file.
            </p>

            {toast && <div className={`kt-toast kt-toast-${toast.type}`}>{toast.msg}</div>}

            {quotations.length === 0 ? (
                <div className="kt-empty">
                    <div className="kt-empty-icon">📋</div>
                    <p>No quotations yet. Use <strong>Create Quotation</strong> to get started.</p>
                </div>
            ) : (
                <div style={{ overflowX: 'auto' }}>
                    <table className="kt-table">
                        <thead>
                            <tr>
                                <th>#</th><th>Customer</th><th>Total (NPR)</th>
                                <th>Status</th><th>Fulfillment / Invoice</th><th>Date</th><th>Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {quotations.map(q => (
                                <React.Fragment key={q.quotation_id}>
                                    <tr>
                                        <td style={{ fontWeight: 700, color: 'var(--kt-primary)' }}>
                                            {q.quotation_number || `#${q.quotation_id}`}
                                        </td>
                                        <td>{q.customer_name || '—'}</td>
                                        <td style={{ fontVariantNumeric: 'tabular-nums' }}>
                                            {Number(q.total_amount ?? q.grand_total ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                                        </td>
                                        <td>
                                            <span className={BADGE_CLASS[q.status] || 'kt-badge'}>{q.status}</span>
                                        </td>
                                        <td style={{ fontSize: 12 }}>
                                            {q.status === 'accepted' ? (
                                                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                                    <span><strong>{q.order_number || 'Order pending'}</strong>{q.order_status ? ` · ${q.order_status}` : ''}</span>
                                                    {q.delivery_status && (
                                                        <span style={{ color: 'var(--kt-text-muted)' }}>
                                                            🚚 {q.delivery_status}{q.lr_number ? ` (LR: ${q.lr_number})` : ''}
                                                        </span>
                                                    )}
                                                    {q.invoice_id && (
                                                        <button type="button" className="kt-btn kt-btn-sm kt-btn-secondary"
                                                            style={{ width: 'fit-content', fontSize: 11, padding: '2px 8px', marginTop: 2 }}
                                                            onClick={() => setActiveInvoiceId(q.invoice_id)}>
                                                            🧾 {q.invoice_number} ({q.invoice_status})
                                                        </button>
                                                    )}
                                                </div>
                                            ) : <span style={{ color: 'var(--kt-text-muted)' }}>—</span>}
                                        </td>
                                        <td style={{ color: 'var(--kt-text-muted)', fontSize: 12 }}>
                                            {q.created_at?.slice(0, 10) || '—'}
                                        </td>
                                        <td>
                                            <div style={{ display: 'flex', gap: 6 }}>
                                                <button className="kt-btn kt-btn-sm kt-btn-secondary"
                                                    onClick={() => viewDetail(q.quotation_id)}>
                                                    {selected === q.quotation_id ? 'Close' : '👁 View'}
                                                </button>
                                                <button className="kt-btn kt-btn-sm kt-btn-accent"
                                                    disabled={dlLoading === q.quotation_id}
                                                    onClick={() => handleDownload(q)}
                                                    title="Download quotation as text file">
                                                    {dlLoading === q.quotation_id ? '…' : '⬇ Download'}
                                                </button>
                                            </div>
                                        </td>
                                    </tr>
                                    {selected === q.quotation_id && detail && (
                                        <tr>
                                            <td colSpan={7}>
                                                <div style={{ background: 'var(--kt-surface-2)', border: '1px solid var(--kt-border)', borderRadius: 'var(--kt-radius-md)', padding: '16px 20px', margin: '4px 0' }}>
                                                    <p style={{ fontWeight: 700, marginBottom: 8, color: 'var(--kt-text)' }}>
                                                        {detail.quotation_number || `#${detail.quotation_id}`} · {detail.customer_name}
                                                        {detail.contact_phone && <span style={{ color: 'var(--kt-success)', marginLeft: 10 }}>📱 {detail.contact_phone}</span>}
                                                    </p>
                                                    {detail.decline_reason && (
                                                        <p style={{ color: 'var(--kt-danger)', fontSize: 13, marginBottom: 10 }}>Reason: {detail.decline_reason}</p>
                                                    )}
                                                    <table className="kt-table">
                                                        <thead><tr><th>Product / Roll</th><th>Qty (m)</th><th>Unit Price</th><th>Line Total</th></tr></thead>
                                                        <tbody>
                                                            {(detail.items || []).map((item, i) => (
                                                                <tr key={i}>
                                                                    <td>
                                                                        <div>{item.product_name}</div>
                                                                        {(item.than_code || item.shade_lot || item.width_inches) && (
                                                                            <div style={{ fontSize: 11, color: 'var(--kt-text-muted)' }}>
                                                                                {[
                                                                                    item.than_code ? `Roll ${item.than_code}` : null,
                                                                                    item.shade_lot ? `Shade ${item.shade_lot}` : null,
                                                                                    item.width_inches ? `${item.width_inches}"` : null,
                                                                                ].filter(Boolean).join(' · ')}
                                                                            </div>
                                                                        )}
                                                                    </td>
                                                                    <td>{item.quantity}</td>
                                                                    <td>NPR {Number(item.unit_price_at_time ?? item.unit_price ?? 0).toFixed(2)}</td>
                                                                    <td>NPR {Number(item.line_total).toFixed(2)}</td>
                                                                </tr>
                                                            ))}
                                                        </tbody>
                                                    </table>
                                                </div>
                                            </td>
                                        </tr>
                                    )}
                                </React.Fragment>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            <TaxInvoiceModal
                invoiceId={activeInvoiceId}
                endpointPrefix="/dealers/cockpit/invoices"
                readOnly
                onClose={() => setActiveInvoiceId(null)}
            />
        </div>
    )
}
