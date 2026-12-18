import { useEffect, useState, useCallback } from 'react'
import API from '../api'

const SPEED_COLORS = { fast: '#22c55e', medium: '#f59e0b', slow: '#ef4444', new: '#6366f1', dead: '#9ca3af' }

const emptyBaleForm = {
    bale_code: '', supplier_id: '', factory_name: '', arrival_date: '',
    purchase_cost: '', transport_cost: '', total_rolls: '',
    fabric_category: '', purchase_invoice: '', po_id: '', expected_meters: ''
}

const emptyThanRow = () => ({
    than_code: '', fabric_type: '', color: '', design: '', gsm: '',
    shade_lot: '', width_inches: '', shrinkage_pct: '', finish_type: '',
    meter_length: '', cost_per_meter: '', selling_price: '',
    warehouse_location: '', product_id: ''
})

function RollBarcodeSvg({ code = '' }) {
    const bits = String(code).split('').flatMap(ch => {
        const n = ch.charCodeAt(0)
        return [1, (n & 1) ? 2 : 1, 1, (n & 2) ? 2 : 1, 1, (n & 4) ? 2 : 1]
    })
    let x = 2
    const rects = []
    bits.forEach((w, i) => {
        if (i % 2 === 0) rects.push(<rect key={i} x={x} y={0} width={w * 1.4} height={26} fill="#111827" />)
        x += w * 1.5
    })
    return (
        <svg viewBox={`0 0 ${Math.max(x + 2, 40)} 28`} style={{ width: '100%', height: 28, display: 'block' }}>
            {rects}
        </svg>
    )
}

function marginPct(cost, sell) {
    const c = Number(cost), s = Number(sell)
    if (!c || !s || c <= 0) return null
    return ((s - c) / c * 100).toFixed(1)
}

export default function BaleManager({ user }) {
    // Hard guard — never render if user object is incomplete
    if (!user || !user.user_id || !user.role) {
        return (
            <div style={{ padding: '2rem', color: 'var(--color-text-muted)' }}>
                Session error — please log out and log in again.
            </div>
        )
    }

    return <BaleManagerInner user={user} />
}

function BaleManagerInner({ user }) {
    const [bales, setBales]                   = useState([])
    const [suppliers, setSuppliers]           = useState([])
    const [products, setProducts]             = useState([])
    const [openPos, setOpenPos]               = useState([])
    const [baleForm, setBaleForm]             = useState(emptyBaleForm)
    const [baleError, setBaleError]           = useState('')
    const [baleSuccess, setBaleSuccess]       = useState('')
    const [submittingBale, setSubmittingBale] = useState(false)

    const [expandedBale, setExpandedBale]     = useState(null)
    const [baleThans, setBaleThans]           = useState({})
    const [thanRows, setThanRows]             = useState([emptyThanRow()])
    const [thanError, setThanError]           = useState('')
    const [thanSuccess, setThanSuccess]       = useState('')
    const [submittingThan, setSubmittingThan] = useState(false)
    const [loadingThans, setLoadingThans]     = useState(false)
    const [fetchError, setFetchError]         = useState('')
    const [tagModalBale, setTagModalBale]     = useState(null)
    const [returnModal, setReturnModal]       = useState(null) // bale
    const [returnForm, setReturnForm]         = useState({ reason: '', debit_note_amount: '' })
    const [returning, setReturning]           = useState(false)

    // authHeader defined first — before any useCallback that needs it
    const authHeader = useCallback(
        () => ({ 'x-user-id': String(user.user_id), 'x-user-role': user.role }),
        [user.user_id, user.role]
    )

    const fetchBales = useCallback(async () => {
        setFetchError('')
        try {
            const res = await API.get('/bales', { headers: authHeader() })
            setBales(Array.isArray(res.data) ? res.data : [])
        } catch (e) {
            console.error('fetchBales error:', e)
            setFetchError(e?.response?.data?.error || 'Failed to load bales. Is the backend running?')
        }
    }, [authHeader])

    useEffect(() => {
        fetchBales()
        API.get('/suppliers').then(r => setSuppliers(r.data)).catch(() => {})
        API.get('/products').then(r => setProducts(r.data)).catch(() => {})
        API.get('/suppliers/purchase-orders').then(r => setOpenPos(Array.isArray(r.data) ? r.data.filter(p => p.status === 'ordered' || p.status === 'partial') : [])).catch(() => {})
    }, [fetchBales])

    const handleBaleChange = e => {
        const { name, value } = e.target
        if (name === 'po_id' && value) {
            const po = openPos.find(p => String(p.po_id) === String(value))
            if (po) {
                setBaleForm(prev => ({
                    ...prev,
                    po_id: value,
                    supplier_id: String(po.supplier_id),
                    fabric_category: po.fabric_category || prev.fabric_category,
                    total_rolls: String(po.expected_rolls || prev.total_rolls),
                    expected_meters: po.expected_meters ? String(po.expected_meters) : prev.expected_meters,
                    purchase_cost: po.expected_cost ? String(po.expected_cost) : prev.purchase_cost,
                }))
                return
            }
        }
        setBaleForm(prev => ({ ...prev, [name]: value }))
    }

    const handleBaleSubmit = async e => {
        e.preventDefault()
        setBaleError('')
        setBaleSuccess('')
        if (!baleForm.bale_code.trim()) return setBaleError('Bale code is required')
        if (!baleForm.arrival_date)      return setBaleError('Arrival date is required')
        if (!baleForm.purchase_cost || Number(baleForm.purchase_cost) <= 0)
            return setBaleError('Purchase cost must be > 0')
        if (!baleForm.total_rolls || !Number.isInteger(Number(baleForm.total_rolls)) || Number(baleForm.total_rolls) < 1)
            return setBaleError('Total rolls must be a positive integer')
        if (!baleForm.fabric_category.trim()) return setBaleError('Fabric category is required')
        setSubmittingBale(true)
        try {
            await API.post('/bales', baleForm, { headers: authHeader() })
            setBaleSuccess(`Bale "${baleForm.bale_code}" registered!`)
            setBaleForm(emptyBaleForm)
            fetchBales()
        } catch (e) {
            setBaleError(e?.response?.data?.error || 'Failed to register bale')
        } finally {
            setSubmittingBale(false)
        }
    }

    const toggleExpand = async (baleId) => {
        if (expandedBale === baleId) { setExpandedBale(null); return }
        setExpandedBale(baleId)
        setThanRows([emptyThanRow()])
        setThanError('')
        setThanSuccess('')
        if (!baleThans[baleId]) {
            setLoadingThans(true)
            try {
                const res = await API.get(`/bales/${baleId}/thans`, { headers: authHeader() })
                setBaleThans(prev => ({ ...prev, [baleId]: res.data }))
            } catch (e) { console.error(e) }
            finally { setLoadingThans(false) }
        }
    }

    const handleThanChange = (idx, field, value) => {
        setThanRows(prev => {
            const updated = [...prev]
            updated[idx] = { ...updated[idx], [field]: value }
            return updated
        })
    }

    const addThanRow    = () => setThanRows(prev => [...prev, emptyThanRow()])
    const removeThanRow = idx => setThanRows(prev => prev.filter((_, i) => i !== idx))

    const allocateLandedCost = (bale) => {
        const totalMeters = thanRows.reduce((s, r) => s + (Number(r.meter_length) || 0), 0)
        const landedTotal = Number(bale.purchase_cost || 0) + Number(bale.transport_cost || 0)
        if (!totalMeters || totalMeters <= 0) {
            return setThanError('Enter meter_length on rows first to allocate landed cost/m.')
        }
        const costPerM = (landedTotal / totalMeters).toFixed(2)
        setThanError('')
        setThanRows(prev => prev.map(r => ({ ...r, cost_per_meter: costPerM })))
        setThanSuccess(`⚡ Allocated landed cost NPR ${costPerM}/m across ${totalMeters}m (Purchase + Transport).`)
    }

    const handleSubmitThans = async (baleId) => {
        setThanError('')
        setThanSuccess('')
        for (let i = 0; i < thanRows.length; i++) {
            const t = thanRows[i]
            if (!t.than_code.trim() || !t.fabric_type.trim())
                return setThanError(`Row ${i + 1}: than_code and fabric_type are required`)
            if (!t.cost_per_meter || Number(t.cost_per_meter) <= 0)
                return setThanError(`Row ${i + 1}: cost_per_meter must be > 0`)
            if (!t.selling_price || Number(t.selling_price) <= 0)
                return setThanError(`Row ${i + 1}: selling_price must be > 0`)
            if (!t.meter_length || Number(t.meter_length) <= 0)
                return setThanError(`Row ${i + 1}: meter_length must be > 0`)
        }
        setSubmittingThan(true)
        try {
            const res = await API.post(
                `/bales/${baleId}/thans`,
                {
                    thans: thanRows.map(t => ({
                        ...t,
                        product_id: t.product_id || null,
                        gsm: t.gsm ? Number(t.gsm) : null,
                        width_inches: t.width_inches ? Number(t.width_inches) : null,
                        shrinkage_pct: t.shrinkage_pct ? Number(t.shrinkage_pct) : null,
                    }))
                },
                { headers: authHeader() }
            )
            setThanSuccess(`✓ ${res.data.inserted} than(s) added successfully`)
            setThanRows([emptyThanRow()])
            const thanRes = await API.get(`/bales/${baleId}/thans`, { headers: authHeader() })
            setBaleThans(prev => ({ ...prev, [baleId]: thanRes.data }))
            fetchBales()
        } catch (e) {
            setThanError(e?.response?.data?.error || 'Failed to add thans')
        } finally {
            setSubmittingThan(false)
        }
    }

    const openReturnModal = (bale) => {
        setReturnForm({ reason: '', debit_note_amount: String(bale.purchase_cost || '') })
        setReturnModal(bale)
    }

    const handleReturnSubmit = async (e) => {
        e.preventDefault()
        if (!returnModal || !returnForm.reason.trim()) return
        setReturning(true)
        try {
            await API.post(`/bales/${returnModal.bale_id}/return`, returnForm, { headers: authHeader() })
            setBaleSuccess(`Bale "${returnModal.bale_code}" marked returned (Debit Note: NPR ${Number(returnForm.debit_note_amount || 0).toLocaleString()}).`)
            setReturnModal(null)
            fetchBales()
            if (expandedBale === returnModal.bale_id) {
                const thanRes = await API.get(`/bales/${returnModal.bale_id}/thans`, { headers: authHeader() })
                setBaleThans(prev => ({ ...prev, [returnModal.bale_id]: thanRes.data }))
            }
        } catch (err) {
            setBaleError(err?.response?.data?.error || 'Could not process return')
        } finally {
            setReturning(false)
        }
    }

    const speedBadge = (speed) => (
        <span style={{ background: SPEED_COLORS[speed] || '#9ca3af', color: '#fff', borderRadius: 12, padding: '2px 10px', fontSize: 12, fontWeight: 600, textTransform: 'capitalize' }}>
            {speed || 'new'}
        </span>
    )

    return (
        <div style={{ maxWidth: 1100, margin: '0 auto', padding: '0 1rem 2rem' }}>
            <h2 style={{ marginBottom: '1.2rem' }}>Bale Intake</h2>

            {fetchError && (
                <div style={{ background: '#fef2f2', border: '1px solid #fca5a5', borderRadius: 6, padding: '0.75rem 1rem', marginBottom: '1.5rem', color: '#b91c1c', fontSize: 14 }}>
                    ⚠️ {fetchError}
                    <button onClick={fetchBales} style={{ marginLeft: '1rem', fontSize: 13, color: '#b91c1c', background: 'none', border: '1px solid #b91c1c', borderRadius: 4, padding: '2px 10px', cursor: 'pointer' }}>Retry</button>
                </div>
            )}

            <section className="card" style={{ marginBottom: '2rem' }}>
                <h3 style={{ marginBottom: '1rem' }}>Register New Bale</h3>
                <form onSubmit={handleBaleSubmit}>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: '1rem', marginBottom: '1rem' }}>
                        <label className="form-group">
                            <span>Link Mill Purchase Order (PO)</span>
                            <select name="po_id" value={baleForm.po_id} onChange={handleBaleChange} className="input">
                                <option value="">-- Direct intake (No PO) --</option>
                                {openPos.map(p => (
                                    <option key={p.po_id} value={p.po_id}>
                                        {p.po_number} — {p.supplier_name} ({p.fabric_category})
                                    </option>
                                ))}
                            </select>
                        </label>
                        {[['bale_code','Bale Code *','text','e.g. B2026-001'],['arrival_date','Arrival Date *','date',''],['fabric_category','Fabric Category *','text','Cotton, Silk...'],['factory_name','Factory (override)','text','Optional'],['purchase_cost','Purchase Cost (NPR) *','number','0.00'],['transport_cost','Transport Cost (NPR)','number','0.00'],['total_rolls','Total Rolls *','number','12'],['expected_meters','Expected Meters (Short-supply check)','number','Optional'],['purchase_invoice','Invoice #','text','Optional']].map(([name, label, type, ph]) => (
                            <label key={name} className="form-group">
                                <span>{label}</span>
                                <input name={name} type={type} value={baleForm[name]} onChange={handleBaleChange}
                                    placeholder={ph} step={type==='number'?'0.01':undefined} className="input" />
                            </label>
                        ))}
                        <label className="form-group">
                            <span>Supplier</span>
                            <select name="supplier_id" value={baleForm.supplier_id} onChange={handleBaleChange} className="input">
                                <option value="">-- Select supplier --</option>
                                {suppliers.map(s => <option key={s.supplier_id} value={s.supplier_id}>{s.supplier_name}{s.factory_name ? ` (${s.factory_name})` : ''}</option>)}
                            </select>
                        </label>
                    </div>
                    {baleError   && <p style={{ color: 'var(--color-error)',   marginBottom: '.6rem' }}>{baleError}</p>}
                    {baleSuccess && <p style={{ color: 'var(--color-success)', marginBottom: '.6rem' }}>{baleSuccess}</p>}
                    <button type="submit" className="btn btn-primary" disabled={submittingBale}>
                        {submittingBale ? 'Registering...' : 'Register Bale'}
                    </button>
                </form>
            </section>

            <section>
                <h3 style={{ marginBottom: '1rem' }}>All Bales ({bales.length})</h3>
                {bales.length === 0
                    ? <p style={{ color: 'var(--color-text-muted)' }}>{fetchError ? 'Could not load bales.' : 'No bales registered yet.'}</p>
                    : bales.map(bale => (
                        <div key={bale.bale_id} className="card" style={{ marginBottom: '1rem' }}>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem', alignItems: 'center', justifyContent: 'space-between' }}>
                                <div>
                                    <strong style={{ fontSize: '1.05rem' }}>{bale.bale_code}</strong>
                                    <span style={{ marginLeft: 8, color: 'var(--color-text-muted)', fontSize: 13 }}>
                                        {bale.fabric_category} &mdash; {bale.factory_name || bale.supplier_name || 'No supplier'}
                                    </span>
                                    {bale.po_number && (
                                        <span style={{ marginLeft: 8, fontSize: 11, background: '#e0f2fe', color: '#0369a1', padding: '1px 7px', borderRadius: 6, fontWeight: 600 }}>
                                            {bale.po_number}
                                        </span>
                                    )}
                                    {Number(bale.short_meters) > 0 && (
                                        <span style={{ marginLeft: 6, fontSize: 11, background: '#fee2e2', color: '#b91c1c', padding: '1px 7px', borderRadius: 6, fontWeight: 700 }}>
                                            Short: {Number(bale.short_meters).toFixed(1)}m
                                        </span>
                                    )}
                                </div>
                                <div style={{ display: 'flex', gap: '1.5rem', flexWrap: 'wrap', fontSize: 13 }}>
                                    <span>📅 {bale.arrival_date?.slice(0,10)}</span>
                                    <span>📦 {bale.thans_created} thans</span>
                                    <span>🧵 {Number(bale.total_remaining).toFixed(1)} m left</span>
                                    <span>💰 Landed: NPR {Number(bale.total_landed_cost ?? (Number(bale.purchase_cost || 0) + Number(bale.transport_cost || 0))).toLocaleString()}</span>
                                    <span style={{ padding: '2px 10px', borderRadius: 12, fontSize: 12, fontWeight: 600, background: bale.status==='opened'?'#22c55e22':bale.status==='returned'?'#fee2e2':'#6366f122', color: bale.status==='opened'?'#16a34a':bale.status==='returned'?'#b91c1c':'#4f46e5' }}>{bale.status}</span>
                                </div>
                                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                    {bale.status !== 'returned' && (
                                        <button className="btn btn-decline" style={{ fontSize: 12, padding: '4px 10px' }} onClick={() => openReturnModal(bale)}>
                                            ↩️ Return
                                        </button>
                                    )}
                                    <button className="btn btn-secondary" style={{ fontSize: 13, padding: '4px 14px' }} onClick={() => toggleExpand(bale.bale_id)}>
                                        {expandedBale === bale.bale_id ? 'Collapse ▲' : 'View / Add Thans ▼'}
                                    </button>
                                </div>
                            </div>

                            {expandedBale === bale.bale_id && (
                                <div style={{ marginTop: '1.2rem' }}>
                                    {loadingThans ? <p style={{ color: 'var(--color-text-muted)' }}>Loading thans...</p>
                                    : baleThans[bale.bale_id]?.length > 0 ? (
                                        <div style={{ overflowX: 'auto', marginBottom: '1.5rem' }}>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                                                <strong style={{ fontSize: 13 }}>Existing Thans ({baleThans[bale.bale_id].length})</strong>
                                                <button type="button" className="btn btn-secondary" style={{ fontSize: 12, padding: '3px 10px' }}
                                                    onClick={() => setTagModalBale({ bale, thans: baleThans[bale.bale_id] })}>
                                                    🏷 Print Roll Stickers
                                                </button>
                                            </div>
                                            <table style={{ width: '100%', fontSize: 13, borderCollapse: 'collapse' }}>
                                                <thead><tr style={{ background: 'var(--color-surface-offset)', textAlign: 'left' }}>
                                                    {['Code','Type','Color / Design','Shade / Width','Shrink%','Meters','Cost/m','Sell/m','Margin%','Location','Speed'].map(h => <th key={h} style={{ padding: '6px 8px', whiteSpace: 'nowrap' }}>{h}</th>)}
                                                </tr></thead>
                                                <tbody>
                                                    {baleThans[bale.bale_id].map(t => {
                                                        const mp = marginPct(t.cost_per_meter, t.selling_price)
                                                        return (
                                                            <tr key={t.than_id} style={{ borderBottom: '1px solid var(--color-border)' }}>
                                                                <td style={{ padding: '5px 8px', fontWeight: 600 }}>
                                                                    {t.than_code}
                                                                    {(t.is_remnant === 1 || (Number(t.remaining_stock) > 0 && Number(t.remaining_stock) < 3)) && (
                                                                        <span style={{ marginLeft: 4, background: '#fef3c7', color: '#92400e', fontSize: 10, padding: '1px 5px', borderRadius: 6 }}>Remnant</span>
                                                                    )}
                                                                </td>
                                                                <td style={{ padding: '5px 8px' }}>{t.fabric_type}{t.finish_type ? ` (${t.finish_type})` : ''}</td>
                                                                <td style={{ padding: '5px 8px' }}>{[t.color, t.design].filter(Boolean).join(' / ') || '-'}</td>
                                                                <td style={{ padding: '5px 8px', fontSize: 12 }}>
                                                                    {t.shade_lot ? `Lot ${t.shade_lot}` : '—'}
                                                                    {t.width_inches ? ` · ${t.width_inches}"` : ''}
                                                                </td>
                                                                <td style={{ padding: '5px 8px', textAlign: 'right' }}>{t.shrinkage_pct != null ? `${t.shrinkage_pct}%` : '—'}</td>
                                                                <td style={{ padding: '5px 8px', textAlign:'right' }}>{Number(t.remaining_stock).toFixed(1)}</td>
                                                                <td style={{ padding: '5px 8px', textAlign:'right' }}>{Number(t.cost_per_meter).toFixed(2)}</td>
                                                                <td style={{ padding: '5px 8px', textAlign:'right' }}>{Number(t.selling_price).toFixed(2)}</td>
                                                                <td style={{ padding: '5px 8px', textAlign:'right', color: Number(mp)>=20?'#16a34a':Number(mp)<10?'#ef4444':'#b45309' }}>{mp!==null?`${mp}%`:'-'}</td>
                                                                <td style={{ padding: '5px 8px' }}>{t.warehouse_location||'-'}</td>
                                                                <td style={{ padding: '5px 8px' }}>{speedBadge(t.movement_speed)}</td>
                                                            </tr>
                                                        )
                                                    })}
                                                </tbody>
                                            </table>
                                        </div>
                                    ) : <p style={{ color: 'var(--color-text-muted)', marginBottom: '1rem' }}>No thans added yet.</p>}

                                    <h4 style={{ marginBottom: '.7rem' }}>Add Thans</h4>
                                    <div style={{ overflowX: 'auto' }}>
                                        <table style={{ width: '100%', fontSize: 13, borderCollapse: 'collapse', minWidth: 1120 }}>
                                            <thead><tr style={{ background: 'var(--color-surface-offset)' }}>
                                                {['Code *','Type *','Color','Design','Shade Lot','Width"','Shrink%','Finish','GSM','Meters *','Cost/m *','Sell/m *','Margin%','Loc','Product',''].map(h => <th key={h} style={{ padding: '6px 6px', textAlign:'left', whiteSpace:'nowrap' }}>{h}</th>)}
                                            </tr></thead>
                                            <tbody>
                                                {thanRows.map((row, idx) => {
                                                    const mp = marginPct(row.cost_per_meter, row.selling_price)
                                                    const inp = (field, ph, type='text') => (
                                                        <td style={{ padding: '4px 4px' }}>
                                                            <input type={type} step={type==='number'?'0.01':undefined} value={row[field]}
                                                                onChange={e => handleThanChange(idx, field, e.target.value)}
                                                                placeholder={ph}
                                                                style={{ width: '100%', minWidth: type==='number'?64:70, padding: '4px 6px', border: '1px solid var(--color-border)', borderRadius: 4, background: 'var(--color-surface)', color: 'var(--color-text)', fontSize: 12 }} />
                                                        </td>
                                                    )
                                                    return (
                                                        <tr key={idx} style={{ borderBottom: '1px solid var(--color-border)' }}>
                                                            {inp('than_code','TC-001')}
                                                            {inp('fabric_type','Cotton')}
                                                            {inp('color','White')}
                                                            {inp('design','Plain')}
                                                            {inp('shade_lot','L-04')}
                                                            {inp('width_inches','58','number')}
                                                            {inp('shrinkage_pct','2.5','number')}
                                                            {inp('finish_type','Mercerized')}
                                                            {inp('gsm','180','number')}
                                                            {inp('meter_length','50','number')}
                                                            {inp('cost_per_meter','0.00','number')}
                                                            {inp('selling_price','0.00','number')}
                                                            <td style={{ padding: '4px 4px', textAlign:'center', fontWeight:600, color: mp!==null?(Number(mp)>=20?'#16a34a':Number(mp)<10?'#ef4444':'#b45309'):'var(--color-text-muted)' }}>
                                                                {mp!==null?`${mp}%`:'-'}
                                                            </td>
                                                            {inp('warehouse_location','A1')}
                                                            <td style={{ padding: '4px 4px' }}>
                                                                <select value={row.product_id} onChange={e => handleThanChange(idx,'product_id',e.target.value)}
                                                                    style={{ width:'100%', minWidth:90, padding:'4px 4px', border:'1px solid var(--color-border)', borderRadius:4, background:'var(--color-surface)', color:'var(--color-text)', fontSize:12 }}>
                                                                    <option value="">-- none --</option>
                                                                    {products.map(p => <option key={p.product_id} value={p.product_id}>{p.product_name}</option>)}
                                                                </select>
                                                            </td>
                                                            <td style={{ padding: '4px 4px' }}>
                                                                {thanRows.length > 1 && <button onClick={() => removeThanRow(idx)} style={{ color:'#ef4444', background:'none', border:'none', cursor:'pointer', fontSize:16 }} title="Remove">×</button>}
                                                            </td>
                                                        </tr>
                                                    )
                                                })}
                                            </tbody>
                                        </table>
                                    </div>
                                    <div style={{ marginTop: '.8rem', display: 'flex', gap: '.8rem', flexWrap: 'wrap', alignItems: 'center' }}>
                                        <button className="btn btn-secondary" style={{ fontSize:13 }} onClick={addThanRow}>+ Add Row</button>
                                        <button className="btn btn-secondary" style={{ fontSize:13 }} type="button" onClick={() => allocateLandedCost(bale)}>
                                            ⚡ Allocate Landed Cost/m
                                        </button>
                                        <button className="btn btn-primary" style={{ fontSize:13 }} onClick={() => handleSubmitThans(bale.bale_id)} disabled={submittingThan}>
                                            {submittingThan ? 'Saving...' : `Save ${thanRows.length} Than(s)`}
                                        </button>
                                    </div>
                                    {thanError   && <p style={{ color:'var(--color-error)',   marginTop:'.6rem' }}>{thanError}</p>}
                                    {thanSuccess && <p style={{ color:'var(--color-success)', marginTop:'.6rem' }}>{thanSuccess}</p>}
                                </div>
                            )}
                        </div>
                    ))
                }
            </section>

            {/* Printable Roll Barcode Stickers Modal */}
            {tagModalBale && (
                <div className="kt-modal-overlay" onClick={() => setTagModalBale(null)}>
                    <div className="kt-modal" style={{ maxWidth: 820, width: '95%' }} onClick={e => e.stopPropagation()}>
                        <div className="kt-modal-header">
                            <h3>Roll Stickers — Bale {tagModalBale.bale.bale_code}</h3>
                            <div style={{ display: 'flex', gap: 8 }}>
                                <button type="button" className="btn btn-primary" style={{ fontSize: 12, padding: '4px 12px' }} onClick={() => window.print()}>
                                    🖨 Print Tags
                                </button>
                                <button className="kt-modal-close" onClick={() => setTagModalBale(null)}>✕</button>
                            </div>
                        </div>
                        <div className="kt-modal-body" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 12, padding: '1rem' }}>
                            {(tagModalBale.thans || []).map(t => (
                                <div key={t.than_id} style={{ border: '1.5px dashed #94a3b8', borderRadius: 8, padding: 10, background: '#fff', fontSize: 12 }}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, marginBottom: 4 }}>
                                        <span style={{ fontFamily: 'monospace', fontSize: 14 }}>{t.than_code}</span>
                                        <span>NPR {Number(t.selling_price).toFixed(0)}/m</span>
                                    </div>
                                    <RollBarcodeSvg code={t.than_code} />
                                    <div style={{ marginTop: 6, fontWeight: 600 }}>{t.fabric_type} · {[t.color, t.design].filter(Boolean).join(' / ') || 'Standard'}</div>
                                    <div style={{ color: '#475569', fontSize: 11, marginTop: 2 }}>
                                        {[
                                            t.shade_lot ? `Shade: ${t.shade_lot}` : null,
                                            t.width_inches ? `W: ${t.width_inches}"` : null,
                                            t.gsm ? `${t.gsm} GSM` : null,
                                            `Len: ${Number(t.remaining_stock).toFixed(1)}m`,
                                        ].filter(Boolean).join(' · ')}
                                    </div>
                                    <div style={{ color: '#64748b', fontSize: 11, marginTop: 2 }}>
                                        Rack: {t.warehouse_location || 'Unassigned'} · Bale {tagModalBale.bale.bale_code}
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
            )}

            {/* Mill Bale Return / Debit Note Modal */}
            {returnModal && (
                <div className="kt-modal-overlay" onClick={() => setReturnModal(null)}>
                    <div className="kt-modal" style={{ maxWidth: 480, width: '95%' }} onClick={e => e.stopPropagation()}>
                        <div className="kt-modal-header">
                            <h3>Mill Return / Debit Note — {returnModal.bale_code}</h3>
                            <button className="kt-modal-close" onClick={() => setReturnModal(null)}>✕</button>
                        </div>
                        <form onSubmit={handleReturnSubmit}>
                            <div className="kt-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '1rem 1.25rem' }}>
                                <div style={{ fontSize: 13, color: '#475569' }}>
                                    Returning remaining stock in this bale to supplier and logging a mill quality issue.
                                </div>
                                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                                    <span>Return Reason *</span>
                                    <input className="input" value={returnForm.reason} required
                                        onChange={e => setReturnForm(f => ({ ...f, reason: e.target.value }))}
                                        placeholder="e.g. Severe dye shade variation / weaving defects" />
                                </label>
                                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                                    <span>Debit Note Amount (NPR)</span>
                                    <input type="number" step="0.01" min="0" className="input" value={returnForm.debit_note_amount}
                                        onChange={e => setReturnForm(f => ({ ...f, debit_note_amount: e.target.value }))} />
                                </label>
                            </div>
                            <div className="kt-modal-footer">
                                <button type="button" className="btn btn-secondary" onClick={() => setReturnModal(null)}>Cancel</button>
                                <button type="submit" className="btn btn-decline" disabled={returning}>
                                    {returning ? 'Processing…' : 'Confirm Mill Return'}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
        </div>
    )
}
