import React, { useState, useEffect, useCallback } from 'react'
import API from '../../api'
import { useLiveSync } from '../../utils/portalSync'
import WeavingOverviewPanel from './WeavingOverviewPanel'
import WeavingMastersPanel from './WeavingMastersPanel'
import WeavingOrdersPanel from './WeavingOrdersPanel'
import WeavingBeamsPanel from './WeavingBeamsPanel'
import WeavingYarnLedgerPanel from './WeavingYarnLedgerPanel'
import WeavingRollsQcPanel from './WeavingRollsQcPanel'
import WeavingCostingPanel from './WeavingCostingPanel'

const SUB_TABS = [
    { id: 'overview', label: 'Overview & Queue' },
    { id: 'masters', label: 'Masters & Yarn Lots' },
    { id: 'orders', label: 'Orders & Shifts' },
    { id: 'beams', label: 'Warp Beams' },
    { id: 'yarn', label: 'Yarn Ledger & Trace' },
    { id: 'rolls', label: 'Grey Rolls & QC' },
    { id: 'costing', label: 'Costing & Variance' },
]

export default function WeavingDashboard({ user }) {
    const [subTab, setSubTab] = useState('overview')
    const [loading, setLoading] = useState(true)
    const [notice, setNotice] = useState(null)
    const [selectedOrderId, setSelectedOrderId] = useState('')

    const [overview, setOverview] = useState(null)
    const [yarnSpecs, setYarnSpecs] = useState([])
    const [yarnLots, setYarnLots] = useState([])
    const [constructions, setConstructions] = useState([])
    const [looms, setLooms] = useState([])
    const [defectCodes, setDefectCodes] = useState([])
    const [orders, setOrders] = useState([])
    const [beams, setBeams] = useState([])
    const [movements, setMovements] = useState([])
    const [rolls, setRolls] = useState([])
    const [qualityAnalytics, setQualityAnalytics] = useState(null)
    const [products, setProducts] = useState([])
    const [suppliers, setSuppliers] = useState([])
    const [purchaseOrders, setPurchaseOrders] = useState([])
    const [salesOrders, setSalesOrders] = useState([])
    const [customers, setCustomers] = useState([])

    const isApprover = user?.role === 'owner' || user?.role === 'admin'
    const isInternalAllowed = ['owner', 'admin', 'staff'].includes(user?.role)

    const notify = useCallback((type, text) => {
        setNotice({ type, text })
    }, [])

    const refreshAll = useCallback(async () => {
        if (!isInternalAllowed) { setLoading(false); return }
        setLoading(true)
        try {
            const [ov, ys, yl, fc, lm, dc, ord, bm, mv, rl, qa, pr] = await Promise.all([
                API.get('/weaving/overview'),
                API.get('/weaving/yarn-specs'),
                API.get('/weaving/yarn-lots'),
                API.get('/weaving/constructions'),
                API.get('/weaving/looms'),
                API.get('/weaving/defect-codes'),
                API.get('/weaving/orders'),
                API.get('/weaving/beams'),
                API.get('/weaving/yarn-movements'),
                API.get('/weaving/rolls'),
                API.get('/weaving/quality/analytics').catch(() => ({ data: null })),
                API.get('/products').catch(() => ({ data: [] })),
            ])
            setOverview(ov.data)
            setYarnSpecs(ys.data.rows || [])
            setYarnLots(yl.data.rows || [])
            setConstructions(fc.data.rows || [])
            setLooms(lm.data.rows || [])
            setDefectCodes(dc.data.rows || [])
            setOrders(ord.data.rows || [])
            setBeams(bm.data.rows || [])
            setMovements(mv.data.rows || [])
            setRolls(rl.data.rows || [])
            setQualityAnalytics(qa?.data || null)
            setProducts(Array.isArray(pr?.data) ? pr.data : [])

            if (isApprover) {
                const [sup, po, so, cust] = await Promise.all([
                    API.get('/suppliers').catch(() => ({ data: [] })),
                    API.get('/suppliers/purchase-orders').catch(() => ({ data: [] })),
                    API.get('/orders').catch(() => ({ data: [] })),
                    API.get('/customers').catch(() => ({ data: [] })),
                ])
                setSuppliers(Array.isArray(sup?.data) ? sup.data : sup?.data?.rows || [])
                setPurchaseOrders(Array.isArray(po?.data) ? po.data : po?.data?.rows || [])
                setSalesOrders(Array.isArray(so?.data) ? so.data : so?.data?.rows || [])
                setCustomers(Array.isArray(cust?.data) ? cust.data : cust?.data?.rows || [])
            }
        } catch (err) {
            notify('error', err?.response?.data?.error || 'Failed to load weaving data')
        } finally {
            setLoading(false)
        }
    }, [isInternalAllowed, isApprover, notify])

    useEffect(() => {
        refreshAll()
    }, [refreshAll])
    useLiveSync(refreshAll, isInternalAllowed)

    if (!isInternalAllowed) {
        return (
            <div className="card">
                <h3>Access Restricted</h3>
                <p>Grey-Fabric Weaving ERP is restricted to internal manufacturing roles (Owner, Admin, Staff).</p>
            </div>
        )
    }

    const handleTogglePolicy = async (updates) => {
        try {
            await API.put('/weaving/config', updates)
            notify('success', 'Weaving tenant policy updated')
            await refreshAll()
        } catch (err) {
            notify('error', err?.response?.data?.error || 'Failed to update policy')
        }
    }

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div className="card" style={{ margin: 0 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
                    <div>
                        <h2 style={{ margin: 0 }}>Grey-Fabric Weaving ERP</h2>
                        <p style={{ margin: '4px 0 0', fontSize: '0.86rem', opacity: 0.8 }}>
                            Yarn Lots → Constructions → Production Orders → Warp Beams &amp; Looms → Shift Reporting → Grey Roll QC &amp; Sellable Stock Sync
                        </p>
                    </div>
                    <button type="button" className="btn btn-secondary" onClick={refreshAll} disabled={loading}>
                        {loading ? 'Refreshing…' : 'Refresh'}
                    </button>
                </div>

                <div style={{ display: 'flex', gap: '8px', marginTop: '14px', flexWrap: 'wrap' }}>
                    {SUB_TABS.map((t) => (
                        <button
                            key={t.id}
                            type="button"
                            className={`btn ${subTab === t.id ? 'btn-primary' : 'btn-secondary'}`}
                            onClick={() => setSubTab(t.id)}
                        >
                            {t.label}
                        </button>
                    ))}
                </div>
            </div>

            {notice && (
                <div
                    className="card"
                    style={{
                        margin: 0,
                        borderLeft: `4px solid ${notice.type === 'error' ? '#dc2626' : '#16a34a'}`,
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                    }}
                >
                    <span>{notice.text}</span>
                    <button type="button" className="btn btn-secondary" onClick={() => setNotice(null)}>Dismiss</button>
                </div>
            )}

            {subTab === 'overview' && (
                <WeavingOverviewPanel
                    overview={overview}
                    orders={orders}
                    isApprover={isApprover}
                    onTogglePolicy={handleTogglePolicy}
                    onSelectOrder={(orderId) => {
                        setSelectedOrderId(orderId)
                        setSubTab('orders')
                    }}
                />
            )}

            {subTab === 'masters' && (
                <WeavingMastersPanel
                    yarnSpecs={yarnSpecs}
                    yarnLots={yarnLots}
                    constructions={constructions}
                    looms={looms}
                    defectCodes={defectCodes}
                    products={products}
                    suppliers={suppliers}
                    purchaseOrders={purchaseOrders}
                    canManageMasters={isApprover}
                    onRefresh={refreshAll}
                    onNotify={notify}
                />
            )}

            {subTab === 'orders' && (
                <WeavingOrdersPanel
                    orders={orders}
                    constructions={constructions}
                    looms={looms}
                    beams={beams}
                    salesOrders={salesOrders}
                    customers={customers}
                    selectedOrderId={selectedOrderId}
                    setSelectedOrderId={setSelectedOrderId}
                    isApprover={isApprover}
                    onRefresh={refreshAll}
                    onNotify={notify}
                />
            )}

            {subTab === 'beams' && (
                <WeavingBeamsPanel
                    beams={beams}
                    orders={orders}
                    looms={looms}
                    yarnLots={yarnLots}
                    onRefresh={refreshAll}
                    onNotify={notify}
                />
            )}

            {subTab === 'yarn' && (
                <WeavingYarnLedgerPanel
                    yarnLots={yarnLots}
                    orders={orders}
                    beams={beams}
                    movements={movements}
                    isApprover={isApprover}
                    onRefresh={refreshAll}
                    onNotify={notify}
                />
            )}

            {subTab === 'rolls' && (
                <WeavingRollsQcPanel
                    rolls={rolls}
                    orders={orders}
                    beams={beams}
                    defectCodes={defectCodes}
                    qualityAnalytics={qualityAnalytics}
                    onRefresh={refreshAll}
                    onNotify={notify}
                />
            )}

            {subTab === 'costing' && (
                <WeavingCostingPanel
                    orders={orders}
                    selectedOrderId={selectedOrderId}
                    setSelectedOrderId={setSelectedOrderId}
                    isApprover={isApprover}
                    onRefresh={refreshAll}
                    onNotify={notify}
                />
            )}
        </div>
    )
}
