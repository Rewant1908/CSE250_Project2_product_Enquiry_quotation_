import { useCallback, useEffect, useMemo, useState } from 'react'
import API from '../api'
import { useLiveSync } from '../utils/portalSync'

const money  = (v) => `NPR ${Number(v || 0).toLocaleString('en-IN', { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`
const meters = (v) => `${Number(v || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })} m`

function idlePillClass(days, speed) {
    if (speed === 'dead' || Number(days) >= 60) return 'mini-pill danger'
    if (Number(days) >= 30)                     return 'mini-pill warning'
    return 'mini-pill'
}

const speedLabel = { new: 'New', slow: 'Slow', medium: 'Mid', fast: 'Fast', dead: 'Dead' }

export default function OperationsDashboard({ user }) {
    const [dashboard,       setDashboard]       = useState(null)
    const [inventory,       setInventory]       = useState([])
    const [topRetailers,    setTopRetailers]    = useState([])
    const [marginSupplier,  setMarginSupplier]  = useState([])
    const [marginRetailer,  setMarginRetailer]  = useState([])
    const [balePerf,        setBalePerf]        = useState({ best: [], worst: [] })
    const [baleMode,        setBaleMode]        = useState('best')
    const [query,           setQuery]           = useState('')
    const [maxPrice,        setMaxPrice]        = useState('')
    const [remnantsOnly,    setRemnantsOnly]    = useState(false)
    const [loading,         setLoading]         = useState(true)
    const [searching,       setSearching]       = useState(false)
    const [searchDone,      setSearchDone]      = useState(false)
    const [toast,           setToast]           = useState(null)
    const [transferModal,   setTransferModal]   = useState(null) // than row
    const [transferForm,    setTransferForm]    = useState({ to_location: '', notes: '' })
    const [adjustModal,     setAdjustModal]     = useState(null) // { than, movements }
    const [adjustForm,      setAdjustForm]      = useState({ adjustment_type: 'adjustment', deduct_meters: '', new_stock: '', mark_remnant: false, notes: '' })
    const [savingAction,    setSavingAction]    = useState(false)
    const [bundles,         setBundles]         = useState([])
    const [selectedThanIds, setSelectedThanIds] = useState([])
    const [bundleModal,     setBundleModal]     = useState(false)
    const [bundleForm,      setBundleForm]      = useState({ bundle_name: '', bundle_code: '', bundle_price_per_meter: '', notes: '' })

    const authHeader = useCallback(
        () => ({ 'x-user-id': String(user.user_id), 'x-user-role': user.role }),
        [user.user_id, user.role]
    )

    const showToast = (msg, type) => {
        setToast({ msg, type })
        setTimeout(() => setToast(null), 3500)
    }

    const loadDashboard = useCallback(async () => {
        setLoading(true)
        try {
            const [dashRes, retailersRes, marginsRes, marginRetRes, baleBestRes, baleWorstRes, bundleRes] = await Promise.all([
                API.get('/operations/dashboard',          { headers: authHeader() }),
                API.get('/analytics/top-retailers',       { headers: authHeader() }),
                API.get('/analytics/margin-per-supplier', { headers: authHeader() }),
                API.get('/analytics/margin-per-retailer', { headers: authHeader() }),
                API.get('/analytics/bale-performance',    { headers: authHeader(), params: { mode: 'best',  limit: 5 } }),
                API.get('/analytics/bale-performance',    { headers: authHeader(), params: { mode: 'worst', limit: 5 } }),
                API.get('/operations/bundles',            { headers: authHeader() }).catch(() => ({ data: [] })),
            ])
            setDashboard(dashRes.data)
            setTopRetailers(Array.isArray(retailersRes.data)   ? retailersRes.data   : [])
            setMarginSupplier(Array.isArray(marginsRes.data)   ? marginsRes.data     : [])
            setMarginRetailer(Array.isArray(marginRetRes.data) ? marginRetRes.data   : [])
            setBalePerf({
                best:  Array.isArray(baleBestRes.data?.rows)  ? baleBestRes.data.rows  : [],
                worst: Array.isArray(baleWorstRes.data?.rows) ? baleWorstRes.data.rows : [],
            })
            setBundles(Array.isArray(bundleRes.data) ? bundleRes.data : [])
        } catch (err) {
            showToast(err?.response?.data?.error || err.message || 'Could not load dashboard', 'error')
        } finally {
            setLoading(false)
        }
    }, [authHeader])

    const searchInventory = useCallback(async (overrideRemnants) => {
        setSearching(true)
        const params = {}
        if (query.trim()) params.q = query.trim()
        if (maxPrice)     params.max_price = maxPrice
        const useRemnants = overrideRemnants !== undefined ? overrideRemnants : remnantsOnly
        if (useRemnants)  params.remnants_only = 'true'
        try {
            const res = await API.get('/inventory/search', { params, headers: authHeader() })
            setInventory(Array.isArray(res.data) ? res.data : [])
            setSearchDone(true)
        } catch (err) {
            showToast(err?.response?.data?.error || err.message || 'Search failed', 'error')
        } finally {
            setSearching(false)
        }
    }, [query, maxPrice, remnantsOnly, authHeader])

    useLiveSync(loadDashboard)

    const toggleThanSelect = (id) => {
        setSelectedThanIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])
    }

    const handleCreateBundle = async (e) => {
        e.preventDefault()
        if (!bundleForm.bundle_name.trim() || selectedThanIds.length === 0) return
        setSavingAction(true)
        try {
            const res = await API.post('/operations/bundles', {
                bundle_name: bundleForm.bundle_name.trim(),
                bundle_code: bundleForm.bundle_code.trim() || null,
                than_ids: selectedThanIds,
                bundle_price_per_meter: bundleForm.bundle_price_per_meter !== '' ? Number(bundleForm.bundle_price_per_meter) : undefined,
                notes: bundleForm.notes.trim() || null,
            }, { headers: authHeader() })
            showToast(`Bundle ${res.data?.bundle?.bundle_code || ''} created!`, 'success')
            setBundleModal(false)
            setSelectedThanIds([])
            setBundleForm({ bundle_name: '', bundle_code: '', bundle_price_per_meter: '', notes: '' })
            loadDashboard()
            if (searchDone) searchInventory()
        } catch (err) {
            showToast(err?.response?.data?.error || 'Could not create bundle', 'error')
        } finally {
            setSavingAction(false)
        }
    }

    const handleSellBundle = async (bundleId) => {
        try {
            const res = await API.post(`/operations/bundles/${bundleId}/sell`, { payment_method: 'cash' }, { headers: authHeader() })
            showToast(`Bundle sold! Cleared ${res.data?.cleared_thans || 0} rolls.`, 'success')
            loadDashboard()
            if (searchDone) searchInventory()
        } catch (err) {
            showToast(err?.response?.data?.error || 'Could not sell bundle', 'error')
        }
    }

    const openTransfer = (row) => {
        setTransferForm({ to_location: row.warehouse_location || '', notes: '' })
        setTransferModal(row)
    }

    const handleTransferSubmit = async (e) => {
        e.preventDefault()
        if (!transferModal || !transferForm.to_location.trim()) return
        setSavingAction(true)
        try {
            await API.post(`/operations/thans/${transferModal.than_id}/transfer`, transferForm, { headers: authHeader() })
            showToast(`Moved ${transferModal.than_code} → ${transferForm.to_location}`, 'success')
            setTransferModal(null)
            searchInventory()
        } catch (err) {
            showToast(err?.response?.data?.error || 'Transfer failed', 'error')
        } finally {
            setSavingAction(false)
        }
    }

    const openAdjust = async (row) => {
        setAdjustForm({
            adjustment_type: 'adjustment',
            deduct_meters: '',
            new_stock: String(row.remaining_stock ?? ''),
            mark_remnant: Boolean(row.is_remnant) || Number(row.remaining_stock) < 3,
            notes: '',
        })
        setAdjustModal({ than: row, movements: [] })
        try {
            const res = await API.get(`/operations/thans/${row.than_id}/movements`, { headers: authHeader() })
            setAdjustModal({ than: row, movements: res.data?.movements || [] })
        } catch {}
    }

    const handleAdjustSubmit = async (e) => {
        e.preventDefault()
        if (!adjustModal?.than) return
        setSavingAction(true)
        try {
            const payload = {
                adjustment_type: adjustForm.adjustment_type,
                mark_remnant: adjustForm.mark_remnant,
                notes: adjustForm.notes,
            }
            if (adjustForm.deduct_meters !== '' && Number(adjustForm.deduct_meters) > 0) {
                payload.deduct_meters = Number(adjustForm.deduct_meters)
            } else if (adjustForm.new_stock !== '') {
                payload.new_stock = Number(adjustForm.new_stock)
            }
            const res = await API.post(`/operations/thans/${adjustModal.than.than_id}/adjust`, payload, { headers: authHeader() })
            showToast(`Adjusted ${adjustModal.than.than_code}: ${res.data.old_stock}m → ${res.data.new_stock}m`, 'success')
            setAdjustModal(null)
            searchInventory()
            loadDashboard()
        } catch (err) {
            showToast(err?.response?.data?.error || 'Adjustment failed', 'error')
        } finally {
            setSavingAction(false)
        }
    }

    useEffect(() => { loadDashboard() }, [loadDashboard])

    const summary   = useMemo(() => dashboard?.summary || {}, [dashboard])
    const riskRatio = useMemo(() => {
        const total = Number(summary.stock_cost_value || 0)
        if (!total) return 0
        return Math.round((Number(summary.dead_stock_value || 0) / total) * 100)
    }, [summary])

    const riskClass = riskRatio >= 20 ? 'risk-high' : riskRatio >= 10 ? 'risk-mid' : 'risk-low'

    if (loading) return <div className="loading">Loading operations dashboard…</div>

    const baleRows = baleMode === 'best' ? balePerf.best : balePerf.worst

    return (
        <div className="ops-page">
            {toast && <div className={`toast toast-${toast.type}`}>{toast.msg}</div>}

            {/* ── Hero ─────────────────────────────────────────────────────── */}
            <section className="card ops-hero">
                <div>
                    <p className="eyebrow">Wholesale intelligence</p>
                    <h2>Inventory Operating System</h2>
                    <p>
                        Bale-to-Than visibility, retailer memory, stock movement,
                        margin signals, and procurement intelligence in one operating view.
                    </p>
                </div>
                <div className={`ops-risk ${riskClass}`}>
                    <span>Dead stock risk</span>
                    <strong>{riskRatio}%</strong>
                    <small>{money(summary.dead_stock_value)} blocked cost value</small>
                    <small>{summary.dead_than_count || 0} than(s) flagged dead</small>
                </div>
            </section>

            {/* ── Metric strip ──────────────────────────────────────────────── */}
            <section className="metric-grid">
                <Metric label="Bales"            value={summary.total_bales || 0} />
                <Metric label="Thans"            value={summary.total_thans || 0} />
                <Metric label="Available Meters" value={meters(summary.available_meters)} />
                <Metric label="Stock Cost"        value={money(summary.stock_cost_value)} />
                <Metric label="Retail Value"      value={money(summary.stock_retail_value)} />
                <Metric label="Unrealized Margin" value={money(summary.unrealized_margin)} />
            </section>

            {/* ── Category + Supplier ───────────────────────────────────────── */}
            <section className="ops-grid two">
                <Panel title="Category Movement">
                    {dashboard?.categoryMovement?.length ? (
                        <table>
                            <thead>
                                <tr><th>Category</th><th>Sold</th><th>Remaining</th><th>Sell-Through</th><th>Margin</th></tr>
                            </thead>
                            <tbody>
                                {dashboard.categoryMovement.map(row => (
                                    <tr key={row.category}>
                                        <td>{row.category}</td>
                                        <td>{meters(row.sold_meters)}</td>
                                        <td>{meters(row.remaining_meters)}</td>
                                        <td>{Math.round(Number(row.sell_through_rate || 0) * 100)}%</td>
                                        <td className="price-accent">{money(row.realized_margin)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    ) : <p className="empty-state">No category data yet. Add thans to see movement.</p>}
                </Panel>

                <Panel title="Supplier Signals">
                    {dashboard?.supplierSignals?.length ? (
                        <table>
                            <thead>
                                <tr><th>Supplier</th><th>Quality</th><th>Delay</th><th>Sold</th><th>Margin</th></tr>
                            </thead>
                            <tbody>
                                {dashboard.supplierSignals.map(row => (
                                    <tr key={row.supplier_id}>
                                        <td>{row.supplier_name}</td>
                                        <td>{Number(row.quality_rating || 0).toFixed(1)}/5</td>
                                        <td><span className="mini-pill">{row.delay_frequency}</span></td>
                                        <td>{meters(row.meters_sold)}</td>
                                        <td className="price-accent">{money(row.realized_margin)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    ) : <p className="empty-state">No suppliers linked yet.</p>}
                </Panel>
            </section>

            {/* ── Dead Stock + Retailer Memory ─────────────────────────────── */}
            <section className="ops-grid two">
                <Panel title="Dead Stock Watchlist">
                    {dashboard?.deadStock?.length ? (
                        <table>
                            <thead>
                                <tr>
                                    <th>Than</th><th>Fabric</th><th>Stock</th>
                                    <th>Cost Value</th><th>Location</th><th>Speed</th><th>Idle Days</th>
                                </tr>
                            </thead>
                            <tbody>
                                {dashboard.deadStock.map(row => (
                                    <tr key={row.than_id}>
                                        <td>{row.than_code}</td>
                                        <td>{[row.color, row.design, row.fabric_type].filter(Boolean).join(' / ')}</td>
                                        <td>{meters(row.remaining_stock)}</td>
                                        <td className="price-accent">{money(row.cost_value)}</td>
                                        <td>{row.warehouse_location || '—'}</td>
                                        <td>
                                            <span className={`mini-pill ${
                                                row.movement_speed === 'dead' ? 'danger'
                                                : row.movement_speed === 'slow' ? 'warning' : ''
                                            }`}>
                                                {speedLabel[row.movement_speed] || row.movement_speed}
                                            </span>
                                        </td>
                                        <td>
                                            <span className={idlePillClass(row.days_without_movement, row.movement_speed)}>
                                                {row.days_without_movement ?? '—'}d
                                            </span>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    ) : (
                        <p className="empty-state">✅ No dead or slow stock detected. All thans are moving.</p>
                    )}
                </Panel>

                <Panel title="Retailer Memory">
                    {dashboard?.retailerSignals?.length ? (
                        <table>
                            <thead>
                                <tr><th>Retailer</th><th>Prefers</th><th>Payment</th><th>Revenue</th><th>Balance</th></tr>
                            </thead>
                            <tbody>
                                {dashboard.retailerSignals.map(row => (
                                    <tr key={row.retailer_id}>
                                        <td>{row.shop_name}<br /><small>{row.market_location || '—'}</small></td>
                                        <td>{row.preferred_categories || '—'}</td>
                                        <td><span className="mini-pill">{row.payment_pattern}</span></td>
                                        <td>{money(row.revenue)}</td>
                                        <td className={Number(row.outstanding_balance) > 0 ? 'risk-text' : ''}>
                                            {money(row.outstanding_balance)}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    ) : <p className="empty-state">No retailers added yet.</p>}
                </Panel>
            </section>

            {/* ── TOP RETAILERS + MARGIN-PER-SUPPLIER ──────────────────────── */}
            <section className="ops-grid two">
                <Panel title="Top Retailers by Revenue">
                    {topRetailers.length ? (
                        <table>
                            <thead>
                                <tr>
                                    <th>#</th><th>Shop</th><th>Location</th>
                                    <th>Orders</th><th>Revenue</th><th>Margin %</th><th>Balance</th>
                                </tr>
                            </thead>
                            <tbody>
                                {topRetailers.map((row, i) => (
                                    <tr key={row.retailer_id}>
                                        <td className="price-accent">#{i + 1}</td>
                                        <td>
                                            {row.shop_name}
                                            {row.preferred_categories && (
                                                <><br /><small style={{ color: 'var(--color-text-muted,#888)' }}>{row.preferred_categories}</small></>
                                            )}
                                        </td>
                                        <td>{row.market_location || '—'}</td>
                                        <td>{Number(row.order_count || 0)}</td>
                                        <td className="price-accent">{money(row.revenue)}</td>
                                        <td>
                                            <span className={`mini-pill ${Number(row.margin_pct) >= 20 ? '' : 'warning'}`}>
                                                {row.margin_pct != null ? `${row.margin_pct}%` : '—'}
                                            </span>
                                        </td>
                                        <td className={Number(row.outstanding_balance) > 0 ? 'risk-text' : ''}>
                                            {money(row.outstanding_balance)}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    ) : (
                        <p className="empty-state">No retailer transactions yet. Record a sale to see rankings.</p>
                    )}
                </Panel>

                <Panel title="Margin per Supplier">
                    {marginSupplier.length ? (
                        <table>
                            <thead>
                                <tr>
                                    <th>Supplier</th><th>Quality</th><th>Delay</th>
                                    <th>Margin/m</th><th>Total Margin</th><th>Capital Eff.</th>
                                </tr>
                            </thead>
                            <tbody>
                                {marginSupplier.map(row => (
                                    <tr key={row.supplier_id}>
                                        <td>
                                            {row.supplier_name}
                                            {row.trend_alignment && (
                                                <><br /><small style={{ color: 'var(--color-text-muted,#888)' }}>{row.trend_alignment}</small></>
                                            )}
                                        </td>
                                        <td>{Number(row.quality_rating || 0).toFixed(1)}/5</td>
                                        <td><span className="mini-pill">{row.delay_frequency || '—'}</span></td>
                                        <td className="price-accent">
                                            {row.margin_per_meter != null ? money(row.margin_per_meter) + '/m' : '—'}
                                        </td>
                                        <td className="price-accent">{money(row.realized_margin)}</td>
                                        <td>
                                            <span className={`mini-pill ${Number(row.capital_efficiency_pct) >= 30 ? '' : 'warning'}`}>
                                                {row.capital_efficiency_pct != null ? `${row.capital_efficiency_pct}%` : '—'}
                                            </span>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    ) : (
                        <p className="empty-state">No supplier data yet. Add bales from suppliers to see margins.</p>
                    )}
                </Panel>
            </section>

            {/* ── MARGIN PER RETAILER ───────────────────────────────────────── */}
            <section className="card compact-panel">
                <h2>Margin per Retailer</h2>
                {marginRetailer.length ? (
                    <table>
                        <thead>
                            <tr>
                                <th>#</th><th>Shop</th><th>Location</th><th>Orders</th>
                                <th>Revenue</th><th>Total Margin</th><th>Margin %</th>
                                <th>Avg/Order</th><th>Payment</th><th>Balance</th>
                            </tr>
                        </thead>
                        <tbody>
                            {marginRetailer.map((row, i) => (
                                <tr key={row.retailer_id}>
                                    <td className="price-accent">#{i + 1}</td>
                                    <td>
                                        {row.shop_name}
                                        {row.preferred_categories && (
                                            <><br /><small style={{ color: 'var(--color-text-muted,#888)' }}>{row.preferred_categories}</small></>
                                        )}
                                    </td>
                                    <td>{row.market_location || '—'}</td>
                                    <td>{Number(row.order_count || 0)}</td>
                                    <td>{money(row.revenue)}</td>
                                    <td className="price-accent">{money(row.total_margin)}</td>
                                    <td>
                                        <span className={`mini-pill ${
                                            Number(row.margin_pct) >= 25 ? '' :
                                            Number(row.margin_pct) >= 15 ? 'warning' : 'danger'
                                        }`}>
                                            {row.margin_pct != null ? `${row.margin_pct}%` : '—'}
                                        </span>
                                    </td>
                                    <td className="price-accent">{money(row.avg_margin_per_order)}</td>
                                    <td><span className="mini-pill">{row.payment_pattern || '—'}</span></td>
                                    <td className={Number(row.outstanding_balance) > 0 ? 'risk-text' : ''}>
                                        {money(row.outstanding_balance)}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                ) : (
                    <p className="empty-state">No retailer margin data yet. Record sales to populate this table.</p>
                )}
            </section>

            {/* ── BALE PERFORMANCE ─────────────────────────────────────────── */}
            <section className="card compact-panel">
                <div className="section-heading inline" style={{ marginBottom: '1rem' }}>
                    <h2>Bale Performance</h2>
                    <div style={{ display: 'flex', gap: '0.5rem' }}>
                        <button
                            className={`btn ${baleMode === 'best' ? 'btn-primary' : 'btn-outline'}`}
                            onClick={() => setBaleMode('best')}
                        >
                            🏆 Best
                        </button>
                        <button
                            className={`btn ${baleMode === 'worst' ? 'btn-primary' : 'btn-outline'}`}
                            onClick={() => setBaleMode('worst')}
                        >
                            ⚠ Worst
                        </button>
                    </div>
                </div>
                {baleRows.length ? (
                    <table>
                        <thead>
                            <tr>
                                <th>Bale</th><th>Supplier</th><th>Thans</th>
                                <th>Meters Sold</th><th>Remaining</th>
                                <th>Revenue</th><th>Total Margin</th>
                                <th>Margin %</th><th>Sell-Through</th><th>Days Old</th>
                            </tr>
                        </thead>
                        <tbody>
                            {baleRows.map(row => (
                                <tr key={row.bale_id}>
                                    <td>{row.bale_code}</td>
                                    <td>{row.supplier_name || '—'}</td>
                                    <td>{Number(row.than_count || 0)}</td>
                                    <td>{meters(row.meters_sold)}</td>
                                    <td>{meters(row.meters_remaining)}</td>
                                    <td>{money(row.revenue)}</td>
                                    <td className="price-accent">{money(row.total_margin)}</td>
                                    <td>
                                        <span className={`mini-pill ${
                                            Number(row.margin_pct) >= 25 ? '' :
                                            Number(row.margin_pct) >= 12 ? 'warning' : 'danger'
                                        }`}>
                                            {row.margin_pct != null ? `${row.margin_pct}%` : '—'}
                                        </span>
                                    </td>
                                    <td>
                                        <span className={`mini-pill ${Number(row.sell_through_pct) >= 70 ? '' : 'warning'}`}>
                                            {row.sell_through_pct != null ? `${row.sell_through_pct}%` : '—'}
                                        </span>
                                    </td>
                                    <td>{row.days_since_arrival != null ? `${row.days_since_arrival}d` : '—'}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                ) : (
                    <p className="empty-state">
                        {baleMode === 'best'
                            ? 'No bale sales data yet. Record sales to see top performers.'
                            : 'No underperforming bales found.'}
                    </p>
                )}
            </section>

            {/* ── Inventory Search ─────────────────────────────────────────── */}
            <section className="card">
                <div className="section-heading inline">
                    <div>
                        <h2>Inventory Search</h2>
                        <p className="muted-copy">Search by fabric, colour, design, category, than code, or warehouse location.</p>
                    </div>
                </div>
                <div className="search-row" style={{ flexWrap: 'wrap' }}>
                    <input
                        value={query}
                        onChange={e => setQuery(e.target.value)}
                        onKeyDown={e => e.key === 'Enter' && searchInventory()}
                        placeholder="e.g. black floral cotton, shade L-04, Rack-A1"
                    />
                    <input
                        type="number"
                        min="0"
                        value={maxPrice}
                        onChange={e => setMaxPrice(e.target.value)}
                        placeholder="Max price/m"
                    />
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                        <input
                            type="checkbox"
                            checked={remnantsOnly}
                            onChange={e => {
                                const val = e.target.checked
                                setRemnantsOnly(val)
                                searchInventory(val)
                            }}
                        />
                        <span>Remnants (&lt;3m)</span>
                    </label>
                    <button className="btn btn-primary" onClick={() => searchInventory()} disabled={searching}>
                        {searching ? 'Searching…' : 'Search'}
                    </button>
                    {selectedThanIds.length > 0 && (
                        <button type="button" className="btn btn-secondary" onClick={() => setBundleModal(true)}>
                            🎁 Bundle Selected ({selectedThanIds.length})
                        </button>
                    )}
                </div>

                {searchDone && (
                    inventory.length ? (
                        <div style={{ overflowX: 'auto' }}>
                        <table>
                            <thead>
                                <tr><th></th><th>Than</th><th>Fabric</th><th>Shade / Width</th><th>Stock</th><th>Price/m</th><th>Margin/m</th><th>Location</th><th>Speed</th><th>Actions</th></tr>
                            </thead>
                            <tbody>
                                {inventory.map(row => (
                                    <tr key={row.than_id}>
                                        <td>
                                            <input type="checkbox" checked={selectedThanIds.includes(row.than_id)} onChange={() => toggleThanSelect(row.than_id)} />
                                        </td>
                                        <td>
                                            <strong>{row.than_code}</strong>
                                            {(row.is_remnant === 1 || Number(row.remaining_stock) < 3) && (
                                                <span style={{ marginLeft: 5, background: '#fef3c7', color: '#92400e', fontSize: 10, padding: '1px 6px', borderRadius: 6, fontWeight: 700 }}>Remnant</span>
                                            )}
                                        </td>
                                        <td>{[row.color, row.design, row.fabric_type].filter(Boolean).join(' / ')}</td>
                                        <td style={{ fontSize: 12 }}>
                                            {row.shade_lot ? `Lot ${row.shade_lot}` : '—'}
                                            {row.width_inches ? ` · ${row.width_inches}"` : ''}
                                        </td>
                                        <td>{meters(row.remaining_stock)}</td>
                                        <td>{money(row.selling_price)}</td>
                                        <td className="price-accent">{money(row.margin_per_meter)}</td>
                                        <td>{row.warehouse_location || '—'}</td>
                                        <td>
                                            <span className={`mini-pill ${
                                                row.movement_speed === 'dead' ? 'danger'
                                                : row.movement_speed === 'slow' ? 'warning' : ''
                                            }`}>
                                                {speedLabel[row.movement_speed] || row.movement_speed}
                                            </span>
                                        </td>
                                        <td style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                            <button type="button" className="btn btn-secondary" style={{ fontSize: 11, padding: '3px 8px' }} onClick={() => openTransfer(row)}>
                                                📦 Transfer
                                            </button>
                                            <button type="button" className="btn btn-secondary" style={{ fontSize: 11, padding: '3px 8px' }} onClick={() => openAdjust(row)}>
                                                ✂️ Adjust
                                            </button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                        </div>
                    ) : (
                        <p className="empty-state">No matching thans found.</p>
                    )
                )}
                {!searchDone && (
                    <p className="muted-copy" style={{ marginTop: '0.75rem' }}>
                        Enter a term above and press Search.
                    </p>
                )}

                {/* Cut-Piece Lot Bundles */}
                {bundles.length > 0 && (
                    <div style={{ marginTop: 22, paddingTop: 16, borderTop: '1px solid #e2e8f0' }}>
                        <h3 style={{ marginBottom: 8, fontSize: 15 }}>Cut-Piece &amp; Remnant Lot Bundles ({bundles.length})</h3>
                        <div style={{ overflowX: 'auto' }}>
                            <table>
                                <thead>
                                    <tr><th>Bundle</th><th>Category</th><th>Rolls</th><th>Total Meters</th><th>Lot Rate/m</th><th>Total Value</th><th>Status</th><th>Action</th></tr>
                                </thead>
                                <tbody>
                                    {bundles.map(b => (
                                        <tr key={b.bundle_id}>
                                            <td><strong>{b.bundle_name}</strong><div style={{ fontSize: 11, color: '#64748b' }}>{b.bundle_code}</div></td>
                                            <td>{b.fabric_category || 'Mixed'}</td>
                                            <td style={{ fontSize: 12 }}>{b.than_codes || `${b.item_count} rolls`}</td>
                                            <td>{meters(b.total_meters)}</td>
                                            <td>{money(b.bundle_price_per_meter)}</td>
                                            <td style={{ fontWeight: 700 }}>{money(Number(b.total_meters || 0) * Number(b.bundle_price_per_meter || 0))}</td>
                                            <td><span className="mini-pill">{b.status}</span></td>
                                            <td>
                                                {b.status === 'available' ? (
                                                    <button type="button" className="btn btn-primary" style={{ fontSize: 11, padding: '3px 9px' }} onClick={() => handleSellBundle(b.bundle_id)}>
                                                        Sell Lot
                                                    </button>
                                                ) : '—'}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>
                )}
            </section>

            {/* Cut-Piece Lot Bundle Modal */}
            {bundleModal && (
                <div className="kt-modal-overlay" onClick={() => setBundleModal(false)}>
                    <div className="kt-modal" style={{ maxWidth: 460, width: '95%' }} onClick={e => e.stopPropagation()}>
                        <div className="kt-modal-header">
                            <h3>Create Cut-Piece Lot Bundle ({selectedThanIds.length} rolls)</h3>
                            <button className="kt-modal-close" onClick={() => setBundleModal(false)}>✕</button>
                        </div>
                        <form onSubmit={handleCreateBundle}>
                            <div className="kt-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '1rem 1.25rem' }}>
                                <label style={{ fontSize: 12 }}>
                                    <span>Bundle Name *</span>
                                    <input className="input" required placeholder="e.g. Cotton Remnant Value Pack #1"
                                        value={bundleForm.bundle_name} onChange={e => setBundleForm(f => ({ ...f, bundle_name: e.target.value }))} />
                                </label>
                                <label style={{ fontSize: 12 }}>
                                    <span>Bundle Code (optional)</span>
                                    <input className="input" placeholder="Auto-generated if blank"
                                        value={bundleForm.bundle_code} onChange={e => setBundleForm(f => ({ ...f, bundle_code: e.target.value }))} />
                                </label>
                                <label style={{ fontSize: 12 }}>
                                    <span>Bundle Rate / m (defaults to 15% off avg)</span>
                                    <input type="number" step="0.01" min="0" className="input" placeholder="e.g. 190"
                                        value={bundleForm.bundle_price_per_meter} onChange={e => setBundleForm(f => ({ ...f, bundle_price_per_meter: e.target.value }))} />
                                </label>
                                <label style={{ fontSize: 12 }}>
                                    <span>Notes</span>
                                    <input className="input" placeholder="Mixed shades / sample pack notes"
                                        value={bundleForm.notes} onChange={e => setBundleForm(f => ({ ...f, notes: e.target.value }))} />
                                </label>
                            </div>
                            <div className="kt-modal-footer">
                                <button type="button" className="btn btn-secondary" onClick={() => setBundleModal(false)}>Cancel</button>
                                <button type="submit" className="btn btn-primary" disabled={savingAction}>
                                    {savingAction ? 'Creating…' : 'Create Lot Bundle'}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {/* Rack-to-Rack Transfer Modal */}
            {transferModal && (
                <div className="kt-modal-overlay" onClick={() => setTransferModal(null)}>
                    <div className="kt-modal" style={{ maxWidth: 460, width: '95%' }} onClick={e => e.stopPropagation()}>
                        <div className="kt-modal-header">
                            <h3>Rack Transfer — {transferModal.than_code}</h3>
                            <button className="kt-modal-close" onClick={() => setTransferModal(null)}>✕</button>
                        </div>
                        <form onSubmit={handleTransferSubmit}>
                            <div className="kt-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '1rem 1.25rem' }}>
                                <div style={{ fontSize: 13, color: '#475569' }}>
                                    Current Location: <strong>{transferModal.warehouse_location || 'Unassigned'}</strong> · Stock: <strong>{meters(transferModal.remaining_stock)}</strong>
                                </div>
                                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                                    <span>New Warehouse / Rack Location *</span>
                                    <input className="input" value={transferForm.to_location}
                                        onChange={e => setTransferForm(f => ({ ...f, to_location: e.target.value }))}
                                        placeholder="e.g. Rack-B3" required />
                                </label>
                                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                                    <span>Notes</span>
                                    <input className="input" value={transferForm.notes}
                                        onChange={e => setTransferForm(f => ({ ...f, notes: e.target.value }))}
                                        placeholder="Optional reason for relocation" />
                                </label>
                            </div>
                            <div className="kt-modal-footer">
                                <button type="button" className="btn btn-secondary" onClick={() => setTransferModal(null)}>Cancel</button>
                                <button type="submit" className="btn btn-primary" disabled={savingAction}>
                                    {savingAction ? 'Moving…' : 'Confirm Transfer'}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {/* Stock Adjustment / Damage / Cut-Piece Modal */}
            {adjustModal && (
                <div className="kt-modal-overlay" onClick={() => setAdjustModal(null)}>
                    <div className="kt-modal" style={{ maxWidth: 600, width: '95%' }} onClick={e => e.stopPropagation()}>
                        <div className="kt-modal-header">
                            <h3>Adjust / Shrinkage / Remnant — {adjustModal.than.than_code}</h3>
                            <button className="kt-modal-close" onClick={() => setAdjustModal(null)}>✕</button>
                        </div>
                        <form onSubmit={handleAdjustSubmit}>
                            <div className="kt-modal-body" style={{ padding: '1rem 1.25rem' }}>
                                <div style={{ fontSize: 13, marginBottom: 12, color: '#475569' }}>
                                    Current Stock: <strong>{meters(adjustModal.than.remaining_stock)}</strong> · Location: <strong>{adjustModal.than.warehouse_location || '—'}</strong>
                                </div>
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 12 }}>
                                    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                                        <span>Adjustment Type</span>
                                        <select className="input" value={adjustForm.adjustment_type}
                                            onChange={e => setAdjustForm(f => ({ ...f, adjustment_type: e.target.value }))}>
                                            <option value="adjustment">Audit / Shrinkage Adjustment</option>
                                            <option value="damage">Damage / Defect Write-off</option>
                                            <option value="return">Customer Return Restock</option>
                                        </select>
                                    </label>
                                    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                                        <span>Deduct Meters (shrinkage/cut loss)</span>
                                        <input type="number" step="0.01" min="0" className="input" placeholder="e.g. 0.75"
                                            value={adjustForm.deduct_meters}
                                            onChange={e => setAdjustForm(f => ({ ...f, deduct_meters: e.target.value }))} />
                                    </label>
                                    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                                        <span>OR Set Exact Remaining Stock (m)</span>
                                        <input type="number" step="0.01" min="0" className="input"
                                            value={adjustForm.new_stock}
                                            disabled={adjustForm.deduct_meters !== '' && Number(adjustForm.deduct_meters) > 0}
                                            onChange={e => setAdjustForm(f => ({ ...f, new_stock: e.target.value }))} />
                                    </label>
                                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, paddingTop: 18, fontSize: 12, cursor: 'pointer' }}>
                                        <input type="checkbox" checked={adjustForm.mark_remnant}
                                            onChange={e => setAdjustForm(f => ({ ...f, mark_remnant: e.target.checked }))} />
                                        <span>Flag as Cut-Piece / Remnant (Katran)</span>
                                    </label>
                                    <label style={{ gridColumn: '1 / -1', display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                                        <span>Audit / Adjustment Notes</span>
                                        <input className="input" placeholder="e.g. Edge damage trimmed, wash shrinkage"
                                            value={adjustForm.notes}
                                            onChange={e => setAdjustForm(f => ({ ...f, notes: e.target.value }))} />
                                    </label>
                                </div>

                                {(adjustModal.movements || []).length > 0 && (
                                    <div style={{ marginTop: 10 }}>
                                        <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>Recent Stock Movements</div>
                                        <table className="detail-table" style={{ width: '100%', fontSize: 11 }}>
                                            <thead><tr><th>Date</th><th>Type</th><th>Qty</th><th>From → To</th><th>Notes</th></tr></thead>
                                            <tbody>
                                                {adjustModal.movements.slice(0, 6).map(m => (
                                                    <tr key={m.movement_id}>
                                                        <td>{String(m.movement_date).slice(0, 10)}</td>
                                                        <td>{m.movement_type}</td>
                                                        <td>{Number(m.quantity).toFixed(2)} m</td>
                                                        <td>{[m.from_location, m.to_location].filter(Boolean).join(' → ') || '—'}</td>
                                                        <td>{m.notes || '—'}</td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                )}
                            </div>
                            <div className="kt-modal-footer">
                                <button type="button" className="btn btn-secondary" onClick={() => setAdjustModal(null)}>Cancel</button>
                                <button type="submit" className="btn btn-primary" disabled={savingAction}>
                                    {savingAction ? 'Saving…' : 'Save Adjustment'}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
        </div>
    )
}

function Metric({ label, value }) {
    return (
        <div className="metric-card">
            <span>{label}</span>
            <strong>{value}</strong>
        </div>
    )
}

function Panel({ title, children }) {
    return (
        <section className="card compact-panel">
            <h2>{title}</h2>
            {children}
        </section>
    )
}
