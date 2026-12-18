import { useEffect, useState } from 'react'
import API from '../api'

const EMPTY = {
    supplier_name: '', factory_name: '', product_specialization: '',
    quality_rating: '', delay_frequency: 'medium', price_range: '',
    popular_categories: '', return_issues: '', trend_alignment: 'average'
}

const EMPTY_PO = {
    supplier_id: '', fabric_category: '', expected_rolls: '10',
    expected_meters: '', expected_cost: '', expected_arrival: '', notes: ''
}

export default function SupplierManager({ user }) {
    const [suppliers, setSuppliers] = useState([])
    const [pos, setPos]             = useState([])
    const [form, setForm]           = useState(EMPTY)
    const [poForm, setPoForm]       = useState(EMPTY_PO)
    const [editId, setEditId]       = useState(null)
    const [toast, setToast]         = useState(null)
    const [loading, setLoading]     = useState(false)
    const [savingPo, setSavingPo]   = useState(false)
    const [ledgerModal, setLedgerModal] = useState(null)
    const [millPay, setMillPay]     = useState({ amount_paid: '', mode: 'bank', reference_number: '', bale_id: '', notes: '' })
    const [payingMill, setPayingMill] = useState(false)

    const load = () => {
        API.get('/suppliers/full').then(r => setSuppliers(r.data)).catch(() => {})
        API.get('/suppliers/purchase-orders').then(r => setPos(Array.isArray(r.data) ? r.data : [])).catch(() => {})
    }

    useEffect(() => { load() }, [])

    const showToast = (msg, type) => {
        setToast({ msg, type })
        setTimeout(() => setToast(null), 3500)
    }

    const set = (k, v) => setForm(f => ({ ...f, [k]: v }))

    const openSupplierLedger = async (supplierId) => {
        try {
            const res = await API.get(`/suppliers/${supplierId}/ledger`)
            setLedgerModal(res.data)
            const bal = Number(res.data?.summary?.balance_payable || 0)
            setMillPay({ amount_paid: bal > 0 ? bal.toFixed(2) : '', mode: 'bank', reference_number: '', bale_id: '', notes: '' })
        } catch (err) {
            showToast(err?.response?.data?.error || 'Could not load supplier ledger', 'error')
        }
    }

    const handlePayMill = async (e) => {
        e.preventDefault()
        if (!ledgerModal?.supplier?.supplier_id || !millPay.amount_paid) return
        setPayingMill(true)
        try {
            await API.post(`/suppliers/${ledgerModal.supplier.supplier_id}/payments`, {
                amount_paid: Number(millPay.amount_paid),
                mode: millPay.mode,
                reference_number: millPay.reference_number || null,
                bale_id: millPay.bale_id ? Number(millPay.bale_id) : null,
                notes: millPay.notes || null,
            })
            showToast('Mill payment recorded', 'success')
            await openSupplierLedger(ledgerModal.supplier.supplier_id)
        } catch (err) {
            showToast(err?.response?.data?.error || 'Payment failed', 'error')
        } finally {
            setPayingMill(false)
        }
    }

    const handleSave = async () => {
        if (!form.supplier_name.trim())
            return showToast('Supplier name is required', 'error')
        setLoading(true)
        try {
            const payload = {
                ...form,
                quality_rating: form.quality_rating ? parseFloat(form.quality_rating) : null
            }
            const res = editId
                ? await API.put(`/suppliers/${editId}`, payload)
                : await API.post('/suppliers', payload)
            if (res.data.success || res.data.supplier_id) {
                showToast(editId ? 'Supplier updated!' : 'Supplier added!', 'success')
                setForm(EMPTY)
                setEditId(null)
                load()
            } else showToast(res.data.error || 'Failed', 'error')
        } catch (err) {
            showToast(err.response?.data?.error || 'Request failed', 'error')
        } finally { setLoading(false) }
    }

    const handleEdit = (s) => {
        setEditId(s.supplier_id)
        setForm({
            supplier_name:          s.supplier_name || '',
            factory_name:           s.factory_name || '',
            product_specialization: s.product_specialization || '',
            quality_rating:         s.quality_rating ?? '',
            delay_frequency:        s.delay_frequency || 'medium',
            price_range:            s.price_range || '',
            popular_categories:     s.popular_categories || '',
            return_issues:          s.return_issues || '',
            trend_alignment:        s.trend_alignment || 'average'
        })
    }

    const handleDelete = async (id) => {
        if (!confirm('Delete this supplier? This cannot be undone.')) return
        try {
            await API.delete(`/suppliers/${id}`)
            showToast('Supplier deleted', 'success')
            load()
        } catch (err) {
            const msg = err.response?.data?.error || 'Delete failed'
            showToast(msg.includes('foreign key') ? 'Cannot delete: supplier has linked bales.' : msg, 'error')
        }
    }

    const handleCreatePo = async (e) => {
        e.preventDefault()
        if (!poForm.supplier_id || !poForm.fabric_category.trim()) {
            return showToast('Supplier and Fabric Category are required for PO', 'error')
        }
        setSavingPo(true)
        try {
            const res = await API.post('/suppliers/purchase-orders', poForm)
            showToast(`PO ${res.data?.purchase_order?.po_number || ''} created!`, 'success')
            setPoForm(EMPTY_PO)
            load()
        } catch (err) {
            showToast(err.response?.data?.error || 'Failed to create PO', 'error')
        } finally {
            setSavingPo(false)
        }
    }

    const updatePoStatus = async (poId, status) => {
        try {
            await API.patch(`/suppliers/purchase-orders/${poId}/status`, { status })
            showToast(`PO marked ${status}`, 'success')
            load()
        } catch (err) {
            showToast(err.response?.data?.error || 'PO update failed', 'error')
        }
    }

    const ratingColor = (r) => {
        if (!r) return ''
        if (r >= 4.5) return '#15803d'
        if (r >= 3.5) return '#ca8a04'
        return '#dc2626'
    }

    return (
        <div className="card">
            <h2>Supplier Intelligence</h2>
            {toast && <div className={`toast toast-${toast.type}`}>{toast.msg}</div>}

            {/* ── Form ── */}
            <div style={{ background: 'var(--color-surface, #f9f9f9)', border: '1px solid #e2e8f0', borderRadius: 8, padding: '18px 20px', marginBottom: 24 }}>
                <h3 style={{ marginBottom: 14, fontSize: 15 }}>{editId ? 'Edit Supplier' : 'Add New Supplier'}</h3>
                <div className="form-grid">
                    <div className="form-group">
                        <label>Supplier Name *</label>
                        <input value={form.supplier_name} placeholder="e.g. Surat Premium Looms"
                            onChange={e => set('supplier_name', e.target.value)} />
                    </div>
                    <div className="form-group">
                        <label>Factory Name</label>
                        <input value={form.factory_name} placeholder="e.g. SPL Unit 4"
                            onChange={e => set('factory_name', e.target.value)} />
                    </div>
                    <div className="form-group">
                        <label>Specialization</label>
                        <input value={form.product_specialization} placeholder="e.g. Cotton prints and shirting"
                            onChange={e => set('product_specialization', e.target.value)} />
                    </div>
                    <div className="form-group">
                        <label>Price Range</label>
                        <input value={form.price_range} placeholder="e.g. NPR 55-120/m"
                            onChange={e => set('price_range', e.target.value)} />
                    </div>
                    <div className="form-group">
                        <label>Quality Rating (0–5)</label>
                        <input type="number" min="0" max="5" step="0.1" value={form.quality_rating}
                            placeholder="e.g. 4.3"
                            onChange={e => set('quality_rating', e.target.value)} />
                    </div>
                    <div className="form-group">
                        <label>Delay Frequency</label>
                        <select value={form.delay_frequency} onChange={e => set('delay_frequency', e.target.value)}>
                            <option value="low">Low</option>
                            <option value="medium">Medium</option>
                            <option value="high">High</option>
                        </select>
                    </div>
                    <div className="form-group">
                        <label>Trend Alignment</label>
                        <select value={form.trend_alignment} onChange={e => set('trend_alignment', e.target.value)}>
                            <option value="weak">Weak</option>
                            <option value="average">Average</option>
                            <option value="strong">Strong</option>
                        </select>
                    </div>
                    <div className="form-group">
                        <label>Popular Categories</label>
                        <input value={form.popular_categories} placeholder="e.g. Cotton, Shirting"
                            onChange={e => set('popular_categories', e.target.value)} />
                    </div>
                </div>
                <div className="form-group" style={{ marginTop: 8 }}>
                    <label>Return Issues</label>
                    <input value={form.return_issues} placeholder="e.g. Low shrinkage complaints"
                        onChange={e => set('return_issues', e.target.value)} />
                </div>
                <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
                    <button className="btn btn-primary" onClick={handleSave} disabled={loading}>
                        {loading ? 'Saving…' : editId ? 'Update Supplier' : 'Add Supplier'}
                    </button>
                    {editId && (
                        <button className="btn btn-logout" onClick={() => { setEditId(null); setForm(EMPTY) }}>Cancel</button>
                    )}
                </div>
            </div>

            {/* ── Table ── */}
            <table>
                <thead>
                    <tr>
                        <th>Supplier</th><th>Factory</th><th>Specialization</th>
                        <th>Quality</th><th>Delays</th><th>Trend</th><th>Actions</th>
                    </tr>
                </thead>
                <tbody>
                    {suppliers.length === 0 && (
                        <tr><td colSpan={7} style={{ textAlign: 'center', color: '#94a3b8', padding: '2rem' }}>No suppliers yet. Add one above.</td></tr>
                    )}
                    {suppliers.map(s => (
                        <tr key={s.supplier_id}>
                            <td><strong>{s.supplier_name}</strong></td>
                            <td>{s.factory_name || '—'}</td>
                            <td style={{ fontSize: 13, color: '#64748b' }}>{s.product_specialization || '—'}</td>
                            <td style={{ color: ratingColor(s.quality_rating), fontWeight: 600 }}>
                                {s.quality_rating ? `${Number(s.quality_rating).toFixed(1)} / 5` : '—'}
                            </td>
                            <td><span className={`badge badge-${s.delay_frequency}`}>{s.delay_frequency}</span></td>
                            <td><span className={`badge badge-${s.trend_alignment}`}>{s.trend_alignment}</span></td>
                            <td style={{ display: 'flex', gap: 8 }}>
                                <button className="btn btn-secondary" style={{ fontSize: 12, padding: '4px 10px' }} onClick={() => openSupplierLedger(s.supplier_id)}>📒 Ledger</button>
                                <button className="btn btn-accept" onClick={() => handleEdit(s)}>Edit</button>
                                <button className="btn btn-decline" onClick={() => handleDelete(s.supplier_id)}>Delete</button>
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>

            {/* ── Mill Purchase Orders (POs) ── */}
            <div style={{ marginTop: 32, paddingTop: 20, borderTop: '1px solid #e2e8f0' }}>
                <h3 style={{ marginBottom: 12 }}>Mill Purchase Orders ({pos.length})</h3>
                <form onSubmit={handleCreatePo} style={{ background: 'var(--color-surface, #f9f9f9)', border: '1px solid #e2e8f0', borderRadius: 8, padding: '16px 18px', marginBottom: 18 }}>
                    <div className="form-grid">
                        <div className="form-group">
                            <label>Supplier *</label>
                            <select value={poForm.supplier_id} onChange={e => setPoForm(f => ({ ...f, supplier_id: e.target.value }))}>
                                <option value="">Select supplier…</option>
                                {suppliers.map(s => <option key={s.supplier_id} value={s.supplier_id}>{s.supplier_name}</option>)}
                            </select>
                        </div>
                        <div className="form-group">
                            <label>Fabric Category *</label>
                            <input placeholder="e.g. Cotton Shirting" value={poForm.fabric_category}
                                onChange={e => setPoForm(f => ({ ...f, fabric_category: e.target.value }))} />
                        </div>
                        <div className="form-group">
                            <label>Expected Rolls</label>
                            <input type="number" min="1" value={poForm.expected_rolls}
                                onChange={e => setPoForm(f => ({ ...f, expected_rolls: e.target.value }))} />
                        </div>
                        <div className="form-group">
                            <label>Expected Meters</label>
                            <input type="number" step="0.01" min="0" placeholder="e.g. 500" value={poForm.expected_meters}
                                onChange={e => setPoForm(f => ({ ...f, expected_meters: e.target.value }))} />
                        </div>
                        <div className="form-group">
                            <label>Expected Cost (NPR)</label>
                            <input type="number" step="0.01" min="0" placeholder="e.g. 75000" value={poForm.expected_cost}
                                onChange={e => setPoForm(f => ({ ...f, expected_cost: e.target.value }))} />
                        </div>
                        <div className="form-group">
                            <label>Expected Arrival</label>
                            <input type="date" value={poForm.expected_arrival}
                                onChange={e => setPoForm(f => ({ ...f, expected_arrival: e.target.value }))} />
                        </div>
                    </div>
                    <div style={{ display: 'flex', gap: 10, marginTop: 10, alignItems: 'center' }}>
                        <input style={{ flex: 1 }} className="input" placeholder="PO remarks (optional)" value={poForm.notes}
                            onChange={e => setPoForm(f => ({ ...f, notes: e.target.value }))} />
                        <button type="submit" className="btn btn-primary" disabled={savingPo}>
                            {savingPo ? 'Creating…' : '+ Issue Purchase Order'}
                        </button>
                    </div>
                </form>

                <table>
                    <thead>
                        <tr>
                            <th>PO #</th><th>Supplier</th><th>Category</th><th>Expected</th><th>Arrival</th><th>Short Supply</th><th>Status</th><th>Actions</th>
                        </tr>
                    </thead>
                    <tbody>
                        {pos.length === 0 ? (
                            <tr><td colSpan={8} style={{ textAlign: 'center', color: '#94a3b8', padding: '1.5rem' }}>No mill purchase orders issued yet.</td></tr>
                        ) : pos.map(po => (
                            <tr key={po.po_id}>
                                <td style={{ fontWeight: 700 }}>{po.po_number}</td>
                                <td>{po.supplier_name}</td>
                                <td>{po.fabric_category}</td>
                                <td style={{ fontSize: 12 }}>
                                    {po.expected_rolls} rolls · {Number(po.expected_meters || 0).toFixed(0)}m
                                    <div style={{ color: '#64748b' }}>NPR {Number(po.expected_cost || 0).toLocaleString('en-IN')}</div>
                                </td>
                                <td>{po.expected_arrival ? String(po.expected_arrival).slice(0, 10) : '—'}</td>
                                <td style={{ color: Number(po.total_short_meters) > 0 ? '#b91c1c' : '#64748b', fontWeight: Number(po.total_short_meters) > 0 ? 700 : 400 }}>
                                    {Number(po.total_short_meters) > 0 ? `${Number(po.total_short_meters).toFixed(1)}m short` : '—'}
                                </td>
                                <td><span className="badge">{po.status}</span></td>
                                <td style={{ display: 'flex', gap: 6 }}>
                                    {po.status === 'ordered' && (
                                        <>
                                            <button className="btn btn-accept" style={{ fontSize: 11, padding: '3px 8px' }} onClick={() => updatePoStatus(po.po_id, 'received')}>Received</button>
                                            <button className="btn btn-decline" style={{ fontSize: 11, padding: '3px 8px' }} onClick={() => updatePoStatus(po.po_id, 'cancelled')}>Cancel</button>
                                        </>
                                    )}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>

            {/* Supplier Payables Ledger Modal */}
            {ledgerModal && (
                <div className="kt-modal-overlay" onClick={() => setLedgerModal(null)}>
                    <div className="kt-modal" style={{ maxWidth: 820, width: '95%' }} onClick={e => e.stopPropagation()}>
                        <div className="kt-modal-header">
                            <h3>Supplier Payables Ledger — {ledgerModal.supplier?.supplier_name}</h3>
                            <button className="kt-modal-close" onClick={() => setLedgerModal(null)}>✕</button>
                        </div>
                        <div className="kt-modal-body" style={{ padding: '1.25rem' }}>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, marginBottom: 14 }}>
                                <div style={{ background: '#f8fafc', padding: 10, borderRadius: 8 }}>
                                    <div style={{ fontSize: 11, color: '#64748b' }}>Total Purchases</div>
                                    <div style={{ fontSize: 16, fontWeight: 700 }}>NPR {Number(ledgerModal.summary?.total_purchases || 0).toLocaleString('en-IN')}</div>
                                </div>
                                <div style={{ background: '#fff7ed', padding: 10, borderRadius: 8 }}>
                                    <div style={{ fontSize: 11, color: '#9a3412' }}>Debit Notes</div>
                                    <div style={{ fontSize: 16, fontWeight: 700, color: '#9a3412' }}>- NPR {Number(ledgerModal.summary?.total_debit_notes || 0).toLocaleString('en-IN')}</div>
                                </div>
                                <div style={{ background: '#f0fdf4', padding: 10, borderRadius: 8 }}>
                                    <div style={{ fontSize: 11, color: '#166534' }}>Total Paid</div>
                                    <div style={{ fontSize: 16, fontWeight: 700, color: '#166534' }}>NPR {Number(ledgerModal.summary?.total_paid || 0).toLocaleString('en-IN')}</div>
                                </div>
                                <div style={{ background: '#fef2f2', padding: 10, borderRadius: 8 }}>
                                    <div style={{ fontSize: 11, color: '#991b1b' }}>Net Balance Payable</div>
                                    <div style={{ fontSize: 16, fontWeight: 700, color: '#991b1b' }}>NPR {Number(ledgerModal.summary?.balance_payable || 0).toLocaleString('en-IN')}</div>
                                </div>
                            </div>

                            <form onSubmit={handlePayMill} style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 8, padding: '10px 12px', marginBottom: 14 }}>
                                <div style={{ fontSize: 12, fontWeight: 700, color: '#166534', marginBottom: 6 }}>Record Mill Payment</div>
                                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                                    <input type="number" step="0.01" min="0.01" className="input" style={{ width: 130 }} placeholder="Amount" required
                                        value={millPay.amount_paid} onChange={e => setMillPay(p => ({ ...p, amount_paid: e.target.value }))} />
                                    <select className="input" style={{ width: 110 }} value={millPay.mode} onChange={e => setMillPay(p => ({ ...p, mode: e.target.value }))}>
                                        <option value="bank">Bank</option>
                                        <option value="cash">Cash</option>
                                        <option value="upi">UPI</option>
                                        <option value="cheque">Cheque</option>
                                        <option value="mixed">Mixed</option>
                                    </select>
                                    <select className="input" style={{ width: 150 }} value={millPay.bale_id} onChange={e => setMillPay(p => ({ ...p, bale_id: e.target.value }))}>
                                        <option value="">General Account</option>
                                        {(ledgerModal.bales || []).map(b => <option key={b.bale_id} value={b.bale_id}>{b.bale_code}</option>)}
                                    </select>
                                    <input className="input" style={{ flex: 1, minWidth: 140 }} placeholder="NEFT / RTGS / Cheque #"
                                        value={millPay.reference_number} onChange={e => setMillPay(p => ({ ...p, reference_number: e.target.value }))} />
                                    <button type="submit" className="btn btn-primary" disabled={payingMill}>
                                        {payingMill ? 'Saving…' : 'Pay Mill'}
                                    </button>
                                </div>
                            </form>

                            <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>Mill Bales & Debit Notes ({ledgerModal.bales?.length || 0})</div>
                            <table className="detail-table" style={{ width: '100%', fontSize: 12, marginBottom: 14 }}>
                                <thead><tr><th>Bale</th><th>Arrival</th><th>Category</th><th>Cost + Transport</th><th>Debit Note</th><th>Status</th></tr></thead>
                                <tbody>
                                    {(ledgerModal.bales || []).map(b => (
                                        <tr key={b.bale_id}>
                                            <td><strong>{b.bale_code}</strong></td>
                                            <td>{String(b.arrival_date).slice(0, 10)}</td>
                                            <td>{b.fabric_category}</td>
                                            <td>NPR {(Number(b.purchase_cost || 0) + Number(b.transport_cost || 0)).toLocaleString('en-IN')}</td>
                                            <td style={{ color: '#9a3412' }}>{Number(b.debit_note_amount || 0) > 0 ? `- NPR ${Number(b.debit_note_amount).toLocaleString('en-IN')}` : '—'}</td>
                                            <td>{b.status}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>

                            {(ledgerModal.payments || []).length > 0 && (
                                <>
                                    <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>Mill Payments ({ledgerModal.payments.length})</div>
                                    <table className="detail-table" style={{ width: '100%', fontSize: 12 }}>
                                        <thead><tr><th>Date</th><th>Bale</th><th>Mode</th><th>Ref #</th><th>Amount</th></tr></thead>
                                        <tbody>
                                            {ledgerModal.payments.map(p => (
                                                <tr key={p.supplier_payment_id}>
                                                    <td>{String(p.payment_date).slice(0, 10)}</td>
                                                    <td>{p.bale_code || 'General'}</td>
                                                    <td style={{ textTransform: 'uppercase' }}>{p.mode}</td>
                                                    <td>{p.reference_number || '—'}</td>
                                                    <td style={{ fontWeight: 700, color: '#166534' }}>NPR {Number(p.amount_paid).toLocaleString('en-IN')}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </>
                            )}
                        </div>
                    </div>
                </div>
            )}
        </div>
    )
}
