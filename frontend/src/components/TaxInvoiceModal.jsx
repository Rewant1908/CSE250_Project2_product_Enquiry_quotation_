import { useCallback, useEffect, useState } from 'react'
import API from '../api'

const money = (v, currency = 'NPR') =>
    `${currency} ${Number(v || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

const STATUS_STYLE = {
    paid:    { bg: '#dcfce7', color: '#166534' },
    partial: { bg: '#e0f2fe', color: '#075985' },
    unpaid:  { bg: '#fef9c3', color: '#854d0e' },
    overdue: { bg: '#fee2e2', color: '#991b1b' },
}

export default function TaxInvoiceModal({ invoiceId, onClose, onPaid, endpointPrefix = '/invoices', readOnly = false }) {
    const [invoice, setInvoice] = useState(null)
    const [loading, setLoading] = useState(true)
    const [error, setError]     = useState('')
    const [payAmt, setPayAmt]   = useState('')
    const [payMode, setPayMode] = useState('bank')
    const [payRef, setPayRef]   = useState('')
    const [paying, setPaying]   = useState(false)
    const [showCn, setShowCn]   = useState(false)
    const [cnThanId, setCnThanId] = useState('')
    const [cnQty, setCnQty]     = useState('')
    const [cnRate, setCnRate]   = useState('')
    const [cnReason, setCnReason] = useState('')
    const [cnRestock, setCnRestock] = useState(true)
    const [cnSaving, setCnSaving] = useState(false)

    const load = useCallback(async () => {
        if (!invoiceId) return
        setLoading(true); setError('')
        try {
            const res = await API.get(`${endpointPrefix}/${invoiceId}`)
            setInvoice(res.data)
            const bal = Number(res.data.balance_due ?? (res.data.total_amount - res.data.amount_paid))
            setPayAmt(bal > 0 ? bal.toFixed(2) : '')
        } catch (err) {
            setError(err?.response?.data?.error || 'Could not load invoice')
        } finally {
            setLoading(false)
        }
    }, [invoiceId, endpointPrefix])

    useEffect(() => { load() }, [load])

    const handleCollect = async (e) => {
        e.preventDefault()
        if (!payAmt || Number(payAmt) <= 0) return
        setPaying(true); setError('')
        try {
            await API.post(`/invoices/${invoiceId}/payments`, {
                amount_paid: Number(payAmt),
                mode: payMode,
                reference_number: payRef || null,
            })
            setPayRef('')
            await load()
            if (onPaid) onPaid()
        } catch (err) {
            setError(err?.response?.data?.error || 'Payment failed')
        } finally {
            setPaying(false)
        }
    }

    const handleCreditNote = async (e) => {
        e.preventDefault()
        if (!cnQty || Number(cnQty) <= 0 || !cnReason.trim()) return
        setCnSaving(true); setError('')
        try {
            await API.post(`/invoices/${invoiceId}/credit-notes`, {
                than_id: cnThanId ? Number(cnThanId) : null,
                return_qty: Number(cnQty),
                rate: cnRate !== '' ? Number(cnRate) : null,
                reason: cnReason.trim(),
                restock: cnRestock,
            })
            setCnQty(''); setCnRate(''); setCnReason(''); setCnThanId(''); setShowCn(false)
            await load()
            if (onPaid) onPaid()
        } catch (err) {
            setError(err?.response?.data?.error || 'Could not issue credit note')
        } finally {
            setCnSaving(false)
        }
    }

    if (!invoiceId) return null

    const currency = invoice?.organization?.currency || 'NPR'
    const effStatus = invoice?.effective_status || invoice?.status || 'unpaid'
    const st = STATUS_STYLE[effStatus] || STATUS_STYLE.unpaid
    const balanceDue = Number(invoice?.balance_due ?? ((invoice?.total_amount || 0) - (invoice?.amount_paid || 0)))

    return (
        <div className="kt-modal-overlay" onClick={onClose}>
            <div
                className="kt-modal"
                style={{ maxWidth: 760, width: '95%', background: '#ffffff', color: '#1e293b' }}
                onClick={e => e.stopPropagation()}
            >
                <div className="kt-modal-header" style={{ background: '#ffffff', borderBottom: '1px solid #e2e8f0' }}>
                    <h3 style={{ color: '#0f172a' }}>Tax Invoice {invoice?.invoice_number || `#${invoiceId}`}</h3>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                        {invoice && (
                            <button type="button" className="btn btn-secondary" style={{ fontSize: 12, padding: '4px 10px' }} onClick={() => window.print()}>
                                🖨 Print
                            </button>
                        )}
                        <button className="kt-modal-close" onClick={onClose}>✕</button>
                    </div>
                </div>

                <div className="kt-modal-body" style={{ padding: '1.25rem', background: '#ffffff', color: '#1e293b' }}>
                    {loading && <p style={{ color: '#64748b' }}>Loading invoice…</p>}
                    {error && <p style={{ color: '#b91c1c', fontSize: 13, marginBottom: 10 }}>{error}</p>}

                    {invoice && (
                        <div>
                            {/* Seller & Meta Header */}
                            <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 16, borderBottom: '1px solid #e2e8f0', paddingBottom: 12, marginBottom: 12 }}>
                                <div>
                                    <div style={{ fontSize: 18, fontWeight: 700 }}>{invoice.organization?.name || 'KT Impex'}</div>
                                    {invoice.organization?.address && <div style={{ fontSize: 12, color: '#475569' }}>{invoice.organization.address}</div>}
                                    {(invoice.organization?.phone || invoice.organization?.email) && (
                                        <div style={{ fontSize: 12, color: '#475569' }}>
                                            {[invoice.organization.phone, invoice.organization.email].filter(Boolean).join(' · ')}
                                        </div>
                                    )}
                                </div>
                                <div style={{ textAlign: 'right', fontSize: 13 }}>
                                    <div><strong>{invoice.invoice_number}</strong></div>
                                    <div>Date: {String(invoice.invoice_date).slice(0, 10)}</div>
                                    <div>Due: {String(invoice.due_date).slice(0, 10)}</div>
                                    <span style={{ display: 'inline-block', marginTop: 4, background: st.bg, color: st.color, padding: '2px 10px', borderRadius: 10, fontSize: 11, fontWeight: 700, textTransform: 'uppercase' }}>
                                        {effStatus}
                                    </span>
                                </div>
                            </div>

                            {/* Buyer Info */}
                            <div style={{ background: '#f8fafc', borderRadius: 8, padding: '10px 12px', marginBottom: 14, fontSize: 13, display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                                <div>
                                    <div style={{ fontSize: 11, textTransform: 'uppercase', color: '#64748b', fontWeight: 700 }}>Bill To</div>
                                    <div style={{ fontWeight: 700 }}>{invoice.party_name}</div>
                                    {invoice.party_location && <div>{invoice.party_location}</div>}
                                    {invoice.party_phone && <div>Phone: {invoice.party_phone}</div>}
                                    {invoice.party_gst_vat && <div>GST / VAT: {invoice.party_gst_vat}</div>}
                                </div>
                                <div style={{ textAlign: 'right', fontSize: 12, color: '#475569' }}>
                                    {invoice.order_number && <div>Order: <strong>{invoice.order_number}</strong></div>}
                                    {invoice.quotation_number && <div>Quote: <strong>{invoice.quotation_number}</strong></div>}
                                </div>
                            </div>

                            {/* Items Table */}
                            <table className="detail-table" style={{ width: '100%', marginBottom: 14 }}>
                                <thead>
                                    <tr>
                                        <th>Item / Fabric</th>
                                        <th>Than</th>
                                        <th style={{ textAlign: 'right' }}>Qty (m)</th>
                                        <th style={{ textAlign: 'right' }}>Rate</th>
                                        <th style={{ textAlign: 'right' }}>Amount</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {(invoice.items || []).map((item, idx) => (
                                        <tr key={idx}>
                                            <td>{item.product_name}{item.color || item.design ? ` (${[item.color, item.design].filter(Boolean).join(', ')})` : ''}</td>
                                            <td style={{ fontFamily: 'monospace', fontSize: 12 }}>{item.than_code || '—'}</td>
                                            <td style={{ textAlign: 'right' }}>{Number(item.quantity).toFixed(2)}</td>
                                            <td style={{ textAlign: 'right' }}>{money(item.unit_price, currency)}</td>
                                            <td style={{ textAlign: 'right', fontWeight: 600 }}>{money(item.line_total, currency)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>

                            {/* Totals Breakdown */}
                            <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 14 }}>
                                <div style={{ minWidth: 260, fontSize: 13 }}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', padding: '3px 0' }}>
                                        <span>Subtotal</span><span>{money(invoice.subtotal_amount, currency)}</span>
                                    </div>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', padding: '3px 0' }}>
                                        <span>Tax ({Number(invoice.tax_rate).toFixed(1)}%)</span><span>{money(invoice.tax_amount, currency)}</span>
                                    </div>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderTop: '1px solid #cbd5e1', fontWeight: 700, fontSize: 15 }}>
                                        <span>Total</span><span>{money(invoice.total_amount, currency)}</span>
                                    </div>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', padding: '3px 0', color: '#15803d' }}>
                                        <span>Paid</span><span>{money(invoice.amount_paid, currency)}</span>
                                    </div>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 0', fontWeight: 700, color: balanceDue > 0 ? '#b91c1c' : '#15803d' }}>
                                        <span>Balance Due</span><span>{money(balanceDue, currency)}</span>
                                    </div>
                                </div>
                            </div>

                            {/* Quick Payment Collection & Credit Note (Admin only) */}
                            {!readOnly && (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 12 }}>
                                    {balanceDue > 0 && (
                                        <form onSubmit={handleCollect} style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 8, padding: '10px 12px' }}>
                                            <div style={{ fontSize: 12, fontWeight: 700, color: '#166534', marginBottom: 6 }}>Record Payment Against This Invoice</div>
                                            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                                                <input type="number" step="0.01" min="0.01" max={balanceDue} value={payAmt}
                                                    onChange={e => setPayAmt(e.target.value)} className="input" style={{ width: 130 }} placeholder="Amount" required />
                                                <select value={payMode} onChange={e => setPayMode(e.target.value)} className="input" style={{ width: 110 }}>
                                                    <option value="cash">Cash</option>
                                                    <option value="bank">Bank</option>
                                                    <option value="upi">UPI / QR</option>
                                                    <option value="cheque">Cheque</option>
                                                    <option value="mixed">Mixed</option>
                                                </select>
                                                <input value={payRef} onChange={e => setPayRef(e.target.value)} className="input" style={{ flex: 1, minWidth: 140 }} placeholder="UTR / Cheque / Ref #" />
                                                <button type="submit" className="btn btn-primary" disabled={paying} style={{ padding: '6px 14px', fontSize: 13 }}>
                                                    {paying ? 'Saving…' : 'Collect Payment'}
                                                </button>
                                            </div>
                                        </form>
                                    )}
                                    <div>
                                        <button type="button" className="btn btn-secondary" style={{ fontSize: 12, padding: '4px 10px' }} onClick={() => setShowCn(v => !v)}>
                                            {showCn ? 'Hide Credit Note Form' : '↩ Issue Sales Return / Credit Note'}
                                        </button>
                                        {showCn && (
                                            <form onSubmit={handleCreditNote} style={{ background: '#fff7ed', border: '1px solid #fed7aa', borderRadius: 8, padding: '10px 12px', marginTop: 8 }}>
                                                <div style={{ fontSize: 12, fontWeight: 700, color: '#9a3412', marginBottom: 6 }}>Sales Return & Credit Note (with proportional tax)</div>
                                                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                                                    {(invoice.items || []).some(i => i.than_id) && (
                                                        <select className="input" value={cnThanId} onChange={e => {
                                                            const tid = e.target.value
                                                            setCnThanId(tid)
                                                            const match = (invoice.items || []).find(i => String(i.than_id) === String(tid))
                                                            if (match && !cnRate) setCnRate(String(match.unit_price || ''))
                                                        }} style={{ width: 170 }}>
                                                            <option value="">Select roll (optional)…</option>
                                                            {(invoice.items || []).filter(i => i.than_id).map(i => (
                                                                <option key={i.than_id} value={i.than_id}>{i.than_code || i.product_name}</option>
                                                            ))}
                                                        </select>
                                                    )}
                                                    <input type="number" step="0.01" min="0.01" value={cnQty} onChange={e => setCnQty(e.target.value)}
                                                        className="input" style={{ width: 110 }} placeholder="Return (m)" required />
                                                    <input type="number" step="0.01" min="0" value={cnRate} onChange={e => setCnRate(e.target.value)}
                                                        className="input" style={{ width: 110 }} placeholder="Rate/m" />
                                                    <input value={cnReason} onChange={e => setCnReason(e.target.value)}
                                                        className="input" style={{ flex: 1, minWidth: 160 }} placeholder="Return reason (e.g. weave defect)" required />
                                                    <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
                                                        <input type="checkbox" checked={cnRestock} onChange={e => setCnRestock(e.target.checked)} />
                                                        Restock Roll
                                                    </label>
                                                    <button type="submit" className="btn btn-primary" disabled={cnSaving} style={{ padding: '6px 12px', fontSize: 12 }}>
                                                        {cnSaving ? 'Issuing…' : 'Issue Credit Note'}
                                                    </button>
                                                </div>
                                            </form>
                                        )}
                                    </div>
                                </div>
                            )}

                            {/* Credit Notes Applied */}
                            {(invoice.credit_notes || []).length > 0 && (
                                <div style={{ marginBottom: 12 }}>
                                    <div style={{ fontSize: 12, fontWeight: 700, color: '#9a3412', marginBottom: 6 }}>Credit Notes Issued</div>
                                    <table className="detail-table" style={{ width: '100%', fontSize: 12 }}>
                                        <thead><tr><th>Credit Note #</th><th>Date</th><th>Qty</th><th>Reason</th><th style={{ textAlign: 'right' }}>Credit Total</th></tr></thead>
                                        <tbody>
                                            {invoice.credit_notes.map(cn => (
                                                <tr key={cn.credit_note_id}>
                                                    <td><strong>{cn.credit_note_number}</strong></td>
                                                    <td>{String(cn.credit_date).slice(0, 10)}</td>
                                                    <td>{Number(cn.return_qty).toFixed(2)}m {cn.than_code ? `(${cn.than_code})` : ''}</td>
                                                    <td>{cn.reason}</td>
                                                    <td style={{ textAlign: 'right', fontWeight: 600, color: '#9a3412' }}>-{money(cn.total_amount, currency)}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}

                            {/* Payment History */}
                            {(invoice.payments || []).length > 0 && (
                                <div>
                                    <div style={{ fontSize: 12, fontWeight: 700, color: '#475569', marginBottom: 6 }}>Payment History</div>
                                    <table className="detail-table" style={{ width: '100%', fontSize: 12 }}>
                                        <thead><tr><th>Date</th><th>Mode</th><th>Reference</th><th style={{ textAlign: 'right' }}>Amount</th></tr></thead>
                                        <tbody>
                                            {invoice.payments.map(p => (
                                                <tr key={p.payment_id}>
                                                    <td>{String(p.payment_date).slice(0, 10)}</td>
                                                    <td style={{ textTransform: 'uppercase' }}>{p.mode}</td>
                                                    <td>{p.reference_number || '—'}</td>
                                                    <td style={{ textAlign: 'right', fontWeight: 600 }}>{money(p.amount_paid, currency)}</td>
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
    )
}
