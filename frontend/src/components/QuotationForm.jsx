/**
 * QuotationForm.jsx — Textile-Native Dealer Quotation Builder
 * Supports:
 *   - Product + optional specific fabric roll (Than) selection with Shade Lot / Width / Stock
 *   - Automatic tiered wholesale pricing (Cut-Piece <10m, Than Rate, Bale Rate >=50m, or Clearance Offer)
 *   - Live Retailer Credit Limit & Terms check
 *   - Dynamic Organization VAT / GST rate from `/api/dealers/cockpit/kpis`
 *   - Direct prefill from Ageing Stock clearance offers
 */
import { useCallback, useEffect, useState } from 'react'
import API from '../api'
import { useLiveSync } from '../utils/portalSync'

const emptyItem = () => ({
    product_id: '',
    than_id: '',
    product_name: '',
    than_label: '',
    quantity: '',
    unit_price: 0,
    tier_label: 'Than Rate',
    offer_price: null,
})

function resolveTierPrice(product, qtyNum, than, offerPrice) {
    if (offerPrice !== null && offerPrice !== undefined) {
        return { unitPrice: Number(offerPrice), tierLabel: 'Clearance Offer' }
    }
    if (than) {
        return { unitPrice: Number(than.selling_price || product?.base_price || 0), tierLabel: 'Roll Rate' }
    }
    if (!product) return { unitPrice: 0, tierLabel: 'Standard' }

    const base = Number(product.base_price || 0)
    const cut = product.cut_price !== null && product.cut_price !== undefined ? Number(product.cut_price) : null
    const bale = product.bale_price !== null && product.bale_price !== undefined ? Number(product.bale_price) : null

    if (qtyNum > 0 && qtyNum < 10 && cut) {
        return { unitPrice: cut, tierLabel: 'Cut-Piece Rate (<10m)' }
    }
    if (qtyNum >= 50 && bale) {
        return { unitPrice: bale, tierLabel: 'Bale Rate (50m+)' }
    }
    return { unitPrice: base, tierLabel: 'Than Rate' }
}

export default function QuotationForm({ user, prefillThan, onPrefillConsumed }) {
    const [products, setProducts]     = useState([])
    const [thans, setThans]           = useState([])
    const [retailers, setRetailers]   = useState([])
    const [orgBilling, setOrgBilling] = useState({ currency: 'NPR', tax_rate: 13 })
    const [retailerId, setRetailerId] = useState('')
    const [items, setItems]           = useState([emptyItem()])
    const [toast, setToast]           = useState(null)
    const [loading, setLoading]       = useState(false)
    const [preview, setPreview]       = useState(false)

    const loadCatalog = useCallback(() => {
        API.get('/products').then(r => setProducts(Array.isArray(r.data) ? r.data : [])).catch(() => {})
        API.get('/retailers').then(r => setRetailers(Array.isArray(r.data) ? r.data : [])).catch(() => {})
        API.get('/inventory/search', { params: { q: '' } }).then(r => setThans(Array.isArray(r.data) ? r.data : [])).catch(() => {})
        API.get('/dealers/cockpit/kpis').then(r => {
            if (r.data?.org) {
                setOrgBilling({
                    currency: r.data.org.currency || 'NPR',
                    tax_rate: Number(r.data.org.tax_rate ?? 13),
                })
            }
        }).catch(() => {})
    }, [])

    useEffect(() => { loadCatalog() }, [loadCatalog])
    useLiveSync(loadCatalog)

    useEffect(() => {
        if (!prefillThan) return
        const row = {
            product_id: prefillThan.product_id ? String(prefillThan.product_id) : '',
            than_id: String(prefillThan.than_id),
            product_name: prefillThan.product_name || prefillThan.fabric_type,
            than_label: `${prefillThan.than_code} (${prefillThan.fabric_type})`,
            quantity: String(Math.min(Number(prefillThan.remaining_stock || 10), 20)),
            unit_price: Number(prefillThan.offer_price || prefillThan.selling_price || 0),
            tier_label: 'Clearance Offer',
            offer_price: Number(prefillThan.offer_price || prefillThan.selling_price || 0),
        }
        setItems([row])
        if (onPrefillConsumed) onPrefillConsumed()
    }, [prefillThan, onPrefillConsumed])

    const showToast = (msg, type) => {
        setToast({ msg, type })
        setTimeout(() => setToast(null), 4500)
    }

    const addItem    = () => setItems([...items, emptyItem()])
    const removeItem = (i) => setItems(items.filter((_, idx) => idx !== i))

    const updateItem = (i, field, value) => {
        const updated = [...items]
        const row = { ...updated[i], [field]: value }

        if (field === 'product_id') {
            row.than_id = ''
            row.than_label = ''
            row.offer_price = null
        }
        if (field === 'than_id') {
            row.offer_price = null
            const t = thans.find(x => String(x.than_id) === String(value))
            if (t) {
                if (!row.product_id && t.product_id) row.product_id = String(t.product_id)
                row.than_label = `${t.than_code} (${[t.color, t.fabric_type].filter(Boolean).join(' ')})`
                if (!row.product_name) row.product_name = t.product_name || t.fabric_type
            } else {
                row.than_label = ''
            }
        }

        const p = products.find(x => String(x.product_id) === String(row.product_id))
        const t = thans.find(x => String(x.than_id) === String(row.than_id))
        if (p) row.product_name = p.product_name
        else if (t) row.product_name = t.product_name || t.fabric_type

        const qtyNum = parseFloat(row.quantity) || 0
        const { unitPrice, tierLabel } = resolveTierPrice(p, qtyNum, t, row.offer_price)
        row.unit_price = unitPrice
        row.tier_label = tierLabel

        updated[i] = row
        setItems(updated)
    }

    const currency   = orgBilling.currency || 'NPR'
    const taxRate    = Number(orgBilling.tax_rate ?? 13)
    const subtotal   = items.reduce((sum, i) => sum + (Number(i.unit_price) * (parseFloat(i.quantity) || 0)), 0)
    const vat        = subtotal * (taxRate / 100)
    const grandTotal = subtotal + vat

    const selectedRetailer = retailers.find(r => String(r.retailer_id) === String(retailerId))
    const contact_phone    = selectedRetailer?.phone || selectedRetailer?.contact_phone || null
    const validItems       = items.filter(i => (i.product_id || i.than_id) && parseFloat(i.quantity) > 0)

    const currentBal = Number(selectedRetailer?.outstanding_balance || 0)
    const creditLim  = selectedRetailer?.credit_limit !== null && selectedRetailer?.credit_limit !== undefined
        ? Number(selectedRetailer.credit_limit)
        : null
    const exceedsCredit = creditLim !== null && creditLim > 0 && (currentBal + grandTotal) > creditLim

    const handlePreview = (e) => {
        e.preventDefault()
        if (!retailerId)        return showToast('Please select a customer / dealer.', 'error')
        if (!validItems.length) return showToast('Add at least one product or roll with quantity.', 'error')
        setPreview(true)
    }

    const handleSubmit = async () => {
        const customer_name = selectedRetailer?.shop_name || `Customer #${retailerId}`
        setLoading(true)
        setPreview(false)
        try {
            const res = await API.post('/quotations', {
                user_id:       user?.user_id ?? null,
                customer_name,
                contact_phone,
                grand_total:   grandTotal,
                items: validItems.map(i => ({
                    product_id:         i.product_id ? Number(i.product_id) : null,
                    than_id:            i.than_id ? Number(i.than_id) : null,
                    product_name:       i.product_name,
                    quantity:           parseFloat(i.quantity),
                    unit_price_at_time: i.unit_price,
                    unit_price:         i.unit_price,
                    line_total:         i.unit_price * parseFloat(i.quantity),
                }))
            })
            if (res.data.success) {
                const waMsg = contact_phone
                    ? ` WhatsApp notification sent to ${contact_phone}.`
                    : ' (No phone — WhatsApp skipped.)'
                showToast(`✅ Quotation ${res.data.quotation_number} created!${waMsg}`, 'success')
                setRetailerId('')
                setItems([emptyItem()])
            } else {
                showToast(res.data.error || 'Something went wrong.', 'error')
            }
        } catch (err) {
            if (err?.response?.status === 401) return showToast('Session expired — please log in again.', 'error')
            if (err?.response?.status === 403) return showToast('You do not have permission to create quotations.', 'error')
            showToast(err?.response?.data?.error || 'Could not connect to server.', 'error')
        }
        setLoading(false)
    }

    return (
        <div className="kt-card">
            <h2 style={{ color: 'var(--kt-primary)', marginTop: 0, marginBottom: 6 }}>Create Textile Quotation</h2>
            <p style={{ color: 'var(--kt-text-muted)', fontSize: 13, marginBottom: 24 }}>
                Select a dealer and add fabric products or specific warehouse rolls (thans) with automatic tiered pricing.
            </p>

            {toast && <div className={`kt-toast kt-toast-${toast.type}`}>{toast.msg}</div>}

            <form onSubmit={handlePreview}>
                {/* Customer select */}
                <div className="kt-form-group" style={{ maxWidth: 460 }}>
                    <label>Customer / Dealer <span style={{ color: 'var(--kt-danger)' }}>*</span></label>
                    <select value={retailerId} onChange={e => setRetailerId(e.target.value)}>
                        <option value="">Select customer…</option>
                        {retailers.map(r => (
                            <option key={r.retailer_id} value={r.retailer_id}>
                                {r.shop_name}{r.phone ? ` — ${r.phone}` : ''}
                            </option>
                        ))}
                    </select>
                    {retailerId && (
                        <div style={{ fontSize: 12, marginTop: 6, display: 'flex', flexDirection: 'column', gap: 3 }}>
                            <span style={{ color: contact_phone ? 'var(--kt-success)' : 'var(--kt-danger)' }}>
                                {contact_phone
                                    ? `✅ WhatsApp will be sent to ${contact_phone}`
                                    : '⚠️ No phone number — WhatsApp notification will be skipped'}
                            </span>
                            <span style={{ color: 'var(--kt-text-muted)' }}>
                                Balance: <b>{currency} {currentBal.toLocaleString('en-IN')}</b>
                                {creditLim !== null ? ` / Limit: ${currency} ${creditLim.toLocaleString('en-IN')}` : ' · No limit'}
                                {selectedRetailer?.credit_days ? ` (${selectedRetailer.credit_days}d terms)` : ''}
                            </span>
                            {exceedsCredit && (
                                <span style={{ color: '#c2410c', fontWeight: 600 }}>
                                    ⚠️ Quote + current balance exceeds retailer credit limit (admin approval required).
                                </span>
                            )}
                        </div>
                    )}
                </div>

                {/* Product & Roll rows */}
                <p style={{ fontSize: 12, fontWeight: 700, color: 'var(--kt-text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 10 }}>Fabric Line Items</p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 14 }}>
                    {items.map((item, i) => {
                        const prod = products.find(p => String(p.product_id) === String(item.product_id))
                        const roll = thans.find(t => String(t.than_id) === String(item.than_id))
                        const matchingRolls = item.product_id
                            ? thans.filter(t => String(t.product_id) === String(item.product_id) || !t.product_id)
                            : thans
                        const qtyNum = parseFloat(item.quantity) || 0
                        const moqWarn = prod?.min_order_qty && qtyNum > 0 && qtyNum < Number(prod.min_order_qty)
                        const stockWarn = roll && qtyNum > Number(roll.remaining_stock)

                        return (
                            <div key={i} style={{ padding: 10, border: '1px solid var(--kt-border)', borderRadius: 8, background: 'var(--kt-surface-2)' }}>
                                <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                                    <select
                                        style={{ flex: '2 1 190px', border: '1.5px solid var(--kt-border)', borderRadius: 'var(--kt-radius-sm)', padding: '8px 10px', fontSize: 13, color: 'var(--kt-text)', background: 'var(--kt-surface)', outline: 'none' }}
                                        value={item.product_id}
                                        onChange={e => updateItem(i, 'product_id', e.target.value)}
                                    >
                                        <option value="">Select Catalog Product…</option>
                                        {products.map(p => (
                                            <option key={p.product_id} value={p.product_id}>
                                                {p.product_name} — {currency} {Number(p.base_price).toFixed(2)}/m
                                            </option>
                                        ))}
                                    </select>
                                    <select
                                        style={{ flex: '2 1 210px', border: '1.5px solid var(--kt-border)', borderRadius: 'var(--kt-radius-sm)', padding: '8px 10px', fontSize: 13, color: 'var(--kt-text)', background: 'var(--kt-surface)', outline: 'none' }}
                                        value={item.than_id}
                                        onChange={e => updateItem(i, 'than_id', e.target.value)}
                                    >
                                        <option value="">Any Roll (Standard Rate)</option>
                                        {matchingRolls.slice(0, 80).map(t => (
                                            <option key={t.than_id} value={t.than_id}>
                                                {t.than_code} · {[t.color, t.fabric_type].filter(Boolean).join(' ')}
                                                {t.shade_lot ? ` [Lot ${t.shade_lot}]` : ''}
                                                {t.width_inches ? ` ${t.width_inches}"` : ''}
                                                {` (${Number(t.remaining_stock).toFixed(0)}m @ ${Number(t.selling_price).toFixed(0)})`}
                                            </option>
                                        ))}
                                    </select>
                                    <input
                                        type="number"
                                        placeholder="Qty (metres)"
                                        value={item.quantity}
                                        min="0"
                                        step="0.5"
                                        onChange={e => updateItem(i, 'quantity', e.target.value)}
                                        style={{ flex: '1 1 110px', border: '1.5px solid var(--kt-border)', borderRadius: 'var(--kt-radius-sm)', padding: '8px 10px', fontSize: 13, color: 'var(--kt-text)', background: 'var(--kt-surface)', outline: 'none' }}
                                    />
                                    {item.unit_price > 0 && qtyNum > 0 && (
                                        <div style={{ minWidth: 120, textAlign: 'right' }}>
                                            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--kt-primary)' }}>
                                                {currency} {(item.unit_price * qtyNum).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                                            </div>
                                            <div style={{ fontSize: 10, color: 'var(--kt-text-muted)' }}>
                                                {item.tier_label} ({currency} {Number(item.unit_price).toFixed(2)}/m)
                                            </div>
                                        </div>
                                    )}
                                    {items.length > 1 && (
                                        <button type="button" className="kt-btn kt-btn-sm" onClick={() => removeItem(i)}
                                            style={{ background: '#fdf2f2', color: 'var(--kt-danger)', border: '1px solid #f5b7b1', borderRadius: 'var(--kt-radius-sm)' }}>
                                            ✕
                                        </button>
                                    )}
                                </div>
                                {(roll || moqWarn || stockWarn) && (
                                    <div style={{ fontSize: 11, marginTop: 6, display: 'flex', gap: 12, flexWrap: 'wrap', color: 'var(--kt-text-muted)' }}>
                                        {roll && (
                                            <span>
                                                Roll: <b>{roll.than_code}</b>
                                                {roll.shade_lot && ` · Shade ${roll.shade_lot}`}
                                                {roll.width_inches && ` · ${roll.width_inches}"`}
                                                {roll.gsm && ` · ${roll.gsm} GSM`}
                                                {` · Stock: ${Number(roll.remaining_stock).toFixed(1)}m`}
                                            </span>
                                        )}
                                        {moqWarn && <span style={{ color: '#c2410c', fontWeight: 600 }}>⚠️ Below MOQ ({Number(prod.min_order_qty)}m)</span>}
                                        {stockWarn && <span style={{ color: '#b91c1c', fontWeight: 600 }}>⚠️ Exceeds roll stock ({Number(roll.remaining_stock)}m)</span>}
                                    </div>
                                )}
                            </div>
                        )
                    })}
                </div>

                <button type="button" className="kt-btn kt-btn-secondary kt-btn-sm" onClick={addItem} style={{ marginBottom: 20 }}>
                    + Add Line Item
                </button>

                {/* Amount summary */}
                {subtotal > 0 && (
                    <div style={{ background: 'var(--kt-surface-2)', border: '1px solid var(--kt-border)', borderRadius: 'var(--kt-radius-md)', padding: '16px 20px', maxWidth: 340, marginBottom: 20 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: 'var(--kt-text-muted)', marginBottom: 8 }}>
                            <span>Subtotal</span>
                            <span>{currency} {subtotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: 'var(--kt-text-muted)', marginBottom: 10 }}>
                            <span>VAT / GST ({taxRate.toFixed(1)}%)</span>
                            <span>{currency} {vat.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 15, fontWeight: 700, color: 'var(--kt-primary)', borderTop: '1px solid var(--kt-border)', paddingTop: 10 }}>
                            <span>Estimated Total</span>
                            <span>{currency} {grandTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                        </div>
                    </div>
                )}

                <button className="kt-btn kt-btn-primary" type="submit" disabled={loading}>
                    {loading ? '⏳ Creating…' : '👁 Preview & Generate'}
                </button>
            </form>

            {/* ── Preview Modal ──────────────────────────────────────── */}
            {preview && (
                <div className="kt-modal-overlay" onClick={() => setPreview(false)}>
                    <div className="kt-modal" onClick={e => e.stopPropagation()}>
                        <div className="kt-modal-header">
                            <h3>Quotation Preview</h3>
                            <button className="kt-modal-close" onClick={() => setPreview(false)}>✕</button>
                        </div>
                        <div className="kt-modal-body">
                            <p style={{ marginBottom: 12, fontSize: 14 }}>
                                <strong>Customer:</strong> {selectedRetailer?.shop_name}
                                {contact_phone && <span style={{ color: 'var(--kt-success)', marginLeft: 8 }}>📱 {contact_phone}</span>}
                            </p>
                            <table className="kt-table" style={{ marginBottom: 16 }}>
                                <thead>
                                    <tr><th>Product / Roll</th><th>Qty (m)</th><th>Unit Price</th><th>Line Total</th></tr>
                                </thead>
                                <tbody>
                                    {validItems.map((item, i) => (
                                        <tr key={i}>
                                            <td>
                                                <div>{item.product_name}</div>
                                                {item.than_label && <div style={{ fontSize: 11, color: 'var(--kt-text-muted)' }}>{item.than_label}</div>}
                                            </td>
                                            <td>{item.quantity}</td>
                                            <td>{currency} {Number(item.unit_price).toFixed(2)}</td>
                                            <td>{currency} {(item.unit_price * parseFloat(item.quantity)).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                            <div style={{ textAlign: 'right', fontSize: 13, color: 'var(--kt-text-muted)' }}>
                                <div>Subtotal: {currency} {subtotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</div>
                                <div>VAT / GST ({taxRate.toFixed(1)}%): {currency} {vat.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</div>
                                <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--kt-primary)', marginTop: 6 }}>
                                    Estimated Total: {currency} {grandTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                                </div>
                            </div>
                        </div>
                        <div className="kt-modal-footer">
                            <button className="kt-btn kt-btn-secondary" onClick={() => setPreview(false)}>Edit</button>
                            <button className="kt-btn kt-btn-primary" onClick={handleSubmit} disabled={loading}>
                                {loading ? '⏳ Submitting…' : '✅ Confirm & Submit'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    )
}
