import React, { useState } from 'react'
import API from '../../api'
import { StatusPill } from './WeavingOverviewPanel'

export default function WeavingMastersPanel({
    yarnSpecs,
    yarnLots,
    constructions,
    looms,
    defectCodes,
    products = [],
    suppliers = [],
    purchaseOrders = [],
    canManageMasters,
    onRefresh,
    onNotify,
}) {
    const [specForm, setSpecForm] = useState({
        spec_code: '', yarn_name: '', yarn_count: '40s', unit: 'kg', composition: '100% Cotton', ply: 1, standard_cost_per_unit: '',
    })
    const [lotForm, setLotForm] = useState({
        yarn_spec_id: '', supplier_id: '', po_id: '', lot_code: '', received_qty: '', unit_cost: '', warehouse_location: 'YARN_STORE', quality_status: 'approved', reference_doc: '',
    })
    const [constForm, setConstForm] = useState({
        construction_code: '', construction_name: '', warp_yarn_spec_id: '', weft_yarn_spec_id: '', product_id: '',
        epi: '60', ppi: '60', target_width_inches: '63', target_gsm: '130',
        warp_qty_per_output: '0.12', weft_qty_per_output: '0.11', shrinkage_allowance_pct: '2.0', output_unit: 'meter',
    })
    const [loomForm, setLoomForm] = useState({
        loom_code: '', loom_name: '', loom_type: 'rapier', reed_space_inches: '75', daily_capacity_m: '250', location: 'Shed A',
    })
    const [defectForm, setDefectForm] = useState({
        defect_code: '', defect_name: '', severity: 'minor', default_points: 1,
    })

    const submitAction = async (fn, successMsg, reset) => {
        try {
            await fn()
            if (reset) reset()
            onNotify('success', successMsg)
            await onRefresh()
        } catch (err) {
            onNotify('error', err?.response?.data?.error || err.message || 'Operation failed')
        }
    }

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            {!canManageMasters && (
                <div className="card" style={{ borderLeft: '4px solid #d97706', margin: 0 }}>
                    <strong>Read-only Master Access:</strong> Only Owner/Admin can add or edit Yarn Specs, Constructions, Looms, or Defect Codes.
                    Yarn lot receipts can still be posted if authorized.
                </div>
            )}

            {/* Yarn Specifications */}
            <div className="card" style={{ margin: 0 }}>
                <h3 style={{ marginTop: 0 }}>1. Yarn Specifications ({yarnSpecs.length})</h3>
                {canManageMasters && (
                    <form
                        onSubmit={(e) => {
                            e.preventDefault()
                            submitAction(
                                () => API.post('/weaving/yarn-specs', specForm),
                                `Yarn spec "${specForm.spec_code}" created`,
                                () => setSpecForm({ ...specForm, spec_code: '', yarn_name: '', standard_cost_per_unit: '' })
                            )
                        }}
                        className="form-grid"
                        style={{ marginBottom: '12px' }}
                    >
                        <input className="input" placeholder="Code (e.g. CTN-40S-W)" value={specForm.spec_code} onChange={(e) => setSpecForm({ ...specForm, spec_code: e.target.value })} required />
                        <input className="input" placeholder="Name (e.g. 40s Combed Warp)" value={specForm.yarn_name} onChange={(e) => setSpecForm({ ...specForm, yarn_name: e.target.value })} required />
                        <input className="input" placeholder="Count (e.g. 40s)" value={specForm.yarn_count} onChange={(e) => setSpecForm({ ...specForm, yarn_count: e.target.value })} required />
                        <select className="input" value={specForm.unit} onChange={(e) => setSpecForm({ ...specForm, unit: e.target.value })}>
                            <option value="kg">kg</option>
                            <option value="cone">cone</option>
                            <option value="bag">bag</option>
                            <option value="lb">lb</option>
                        </select>
                        <input className="input" placeholder="Composition" value={specForm.composition} onChange={(e) => setSpecForm({ ...specForm, composition: e.target.value })} />
                        <input className="input" type="number" step="0.01" min="0" placeholder="Std Cost / Unit (optional)" value={specForm.standard_cost_per_unit} onChange={(e) => setSpecForm({ ...specForm, standard_cost_per_unit: e.target.value })} />
                        <button className="btn btn-primary" type="submit">Add Yarn Spec</button>
                    </form>
                )}
                <div style={{ overflowX: 'auto' }}>
                    <table className="detail-table">
                        <thead>
                            <tr><th>Code</th><th>Name</th><th>Count</th><th>Composition</th><th>Unit</th><th>Approved Avail</th><th>Status</th></tr>
                        </thead>
                        <tbody>
                            {yarnSpecs.map((ys) => (
                                <tr key={ys.yarn_spec_id}>
                                    <td><strong>{ys.spec_code}</strong></td>
                                    <td>{ys.yarn_name}</td>
                                    <td>{ys.yarn_count} (Ply {ys.ply})</td>
                                    <td>{ys.composition}</td>
                                    <td>{ys.unit}</td>
                                    <td>{Number(ys.approved_available_qty || 0).toFixed(2)} {ys.unit}</td>
                                    <td><StatusPill value={ys.is_active ? 'active' : 'inactive'} /></td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>

            {/* Yarn Lots Receipt */}
            <div className="card" style={{ margin: 0 }}>
                <h3 style={{ marginTop: 0 }}>2. Yarn Lots &amp; Opening / Purchase Receipt ({yarnLots.length})</h3>
                <form
                    onSubmit={(e) => {
                        e.preventDefault()
                        submitAction(
                            () => API.post('/weaving/yarn-lots', {
                                ...lotForm,
                                idempotency_key: `lot-${lotForm.lot_code}-${Date.now()}`,
                            }),
                            `Yarn lot "${lotForm.lot_code}" received`,
                            () => setLotForm({ ...lotForm, lot_code: '', received_qty: '', unit_cost: '', reference_doc: '' })
                        )
                    }}
                    className="form-grid"
                    style={{ marginBottom: '12px' }}
                >
                    <select className="input" value={lotForm.yarn_spec_id} onChange={(e) => setLotForm({ ...lotForm, yarn_spec_id: e.target.value })} required>
                        <option value="">Select Yarn Spec *</option>
                        {yarnSpecs.filter((y) => y.is_active).map((ys) => (
                            <option key={ys.yarn_spec_id} value={ys.yarn_spec_id}>{ys.spec_code} — {ys.yarn_name} ({ys.unit})</option>
                        ))}
                    </select>
                    <input className="input" placeholder="Lot Code (e.g. YLOT-001)" value={lotForm.lot_code} onChange={(e) => setLotForm({ ...lotForm, lot_code: e.target.value })} required />
                    <input className="input" type="number" step="0.001" min="0.001" placeholder="Received Qty *" value={lotForm.received_qty} onChange={(e) => setLotForm({ ...lotForm, received_qty: e.target.value })} required />
                    <input className="input" type="number" step="0.01" min="0" placeholder="Unit Cost (₹/unit)" value={lotForm.unit_cost} onChange={(e) => setLotForm({ ...lotForm, unit_cost: e.target.value })} />
                    <input className="input" placeholder="Store Location" value={lotForm.warehouse_location} onChange={(e) => setLotForm({ ...lotForm, warehouse_location: e.target.value })} />
                    <select className="input" value={lotForm.quality_status} onChange={(e) => setLotForm({ ...lotForm, quality_status: e.target.value })}>
                        <option value="approved">QC Approved</option>
                        <option value="quarantine">Quarantine Hold</option>
                    </select>
                    {suppliers.length > 0 && (
                        <select className="input" value={lotForm.supplier_id} onChange={(e) => setLotForm({ ...lotForm, supplier_id: e.target.value })}>
                            <option value="">Supplier (optional)</option>
                            {suppliers.map((s) => <option key={s.supplier_id} value={s.supplier_id}>{s.supplier_name}</option>)}
                        </select>
                    )}
                    {purchaseOrders.length > 0 && (
                        <select className="input" value={lotForm.po_id} onChange={(e) => setLotForm({ ...lotForm, po_id: e.target.value })}>
                            <option value="">Purchase Order (optional)</option>
                            {purchaseOrders.map((po) => <option key={po.po_id} value={po.po_id}>{po.po_number}</option>)}
                        </select>
                    )}
                    <button className="btn btn-primary" type="submit">Receive Yarn Lot</button>
                </form>
                <div style={{ overflowX: 'auto' }}>
                    <table className="detail-table">
                        <thead>
                            <tr><th>Lot Code</th><th>Spec</th><th>Receipt Date</th><th>Avail / Recv</th><th>Unit Cost</th><th>QC Status</th><th>Quick QC</th></tr>
                        </thead>
                        <tbody>
                            {yarnLots.map((yl) => (
                                <tr key={yl.yarn_lot_id}>
                                    <td><strong>{yl.lot_code}</strong></td>
                                    <td>{yl.spec_code} · {yl.yarn_name}</td>
                                    <td>{yl.receipt_date}</td>
                                    <td>{Number(yl.available_qty).toFixed(2)} / {Number(yl.received_qty).toFixed(2)} {yl.unit}</td>
                                    <td>{yl.unit_cost !== null ? `₹${Number(yl.unit_cost).toFixed(2)}` : <span style={{ color: '#b45309' }}>Missing</span>}</td>
                                    <td><StatusPill value={yl.quality_status} /></td>
                                    <td>
                                        <select
                                            className="input"
                                            value={yl.quality_status}
                                            onChange={(e) => submitAction(
                                                () => API.patch(`/weaving/yarn-lots/${yl.yarn_lot_id}/quality`, { quality_status: e.target.value }),
                                                `Updated lot ${yl.lot_code} QC status`
                                            )}
                                        >
                                            <option value="approved">approved</option>
                                            <option value="quarantine">quarantine</option>
                                            <option value="rejected">rejected</option>
                                        </select>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>

            {/* Fabric Constructions */}
            <div className="card" style={{ margin: 0 }}>
                <h3 style={{ marginTop: 0 }}>3. Fabric Constructions / Sorts ({constructions.length})</h3>
                {canManageMasters && (
                    <form
                        onSubmit={(e) => {
                            e.preventDefault()
                            submitAction(
                                () => API.post('/weaving/constructions', constForm),
                                `Construction "${constForm.construction_code}" saved`,
                                () => setConstForm({ ...constForm, construction_code: '', construction_name: '' })
                            )
                        }}
                        className="form-grid"
                        style={{ marginBottom: '12px' }}
                    >
                        <input className="input" placeholder="Code (e.g. CAM-6060)" value={constForm.construction_code} onChange={(e) => setConstForm({ ...constForm, construction_code: e.target.value })} required />
                        <input className="input" placeholder="Sort Name" value={constForm.construction_name} onChange={(e) => setConstForm({ ...constForm, construction_name: e.target.value })} required />
                        <select className="input" value={constForm.warp_yarn_spec_id} onChange={(e) => setConstForm({ ...constForm, warp_yarn_spec_id: e.target.value })} required>
                            <option value="">Warp Yarn Spec *</option>
                            {yarnSpecs.map((y) => <option key={y.yarn_spec_id} value={y.yarn_spec_id}>{y.spec_code} ({y.unit})</option>)}
                        </select>
                        <select className="input" value={constForm.weft_yarn_spec_id} onChange={(e) => setConstForm({ ...constForm, weft_yarn_spec_id: e.target.value })} required>
                            <option value="">Weft Yarn Spec *</option>
                            {yarnSpecs.map((y) => <option key={y.yarn_spec_id} value={y.yarn_spec_id}>{y.spec_code} ({y.unit})</option>)}
                        </select>
                        <input className="input" type="number" step="0.1" placeholder="Target Width (in)" value={constForm.target_width_inches} onChange={(e) => setConstForm({ ...constForm, target_width_inches: e.target.value })} required />
                        <input className="input" type="number" step="0.1" placeholder="Target GSM" value={constForm.target_gsm} onChange={(e) => setConstForm({ ...constForm, target_gsm: e.target.value })} />
                        <input className="input" type="number" step="0.0001" placeholder="Warp/m (est.)" value={constForm.warp_qty_per_output} onChange={(e) => setConstForm({ ...constForm, warp_qty_per_output: e.target.value })} />
                        <input className="input" type="number" step="0.0001" placeholder="Weft/m (est.)" value={constForm.weft_qty_per_output} onChange={(e) => setConstForm({ ...constForm, weft_qty_per_output: e.target.value })} />
                        {products.length > 0 && (
                            <select className="input" value={constForm.product_id} onChange={(e) => setConstForm({ ...constForm, product_id: e.target.value })}>
                                <option value="">Link Catalog Product (optional)</option>
                                {products.map((p) => <option key={p.product_id} value={p.product_id}>{p.product_name} ({p.category})</option>)}
                            </select>
                        )}
                        <button className="btn btn-primary" type="submit">Create / Version Sort</button>
                    </form>
                )}
                <div style={{ overflowX: 'auto' }}>
                    <table className="detail-table">
                        <thead>
                            <tr><th>Code (Ver)</th><th>Name</th><th>Warp / Weft</th><th>Width / GSM</th><th>Est. Yarn/Unit</th><th>Effective</th></tr>
                        </thead>
                        <tbody>
                            {constructions.map((fc) => (
                                <tr key={fc.construction_id}>
                                    <td><strong>{fc.construction_code}</strong> v{fc.version}</td>
                                    <td>{fc.construction_name}</td>
                                    <td>{fc.warp_spec_code} / {fc.weft_spec_code}</td>
                                    <td>{fc.target_width_inches}&quot; · {fc.target_gsm || '—'} GSM</td>
                                    <td>W:{fc.warp_qty_per_output} · F:{fc.weft_qty_per_output} (+{fc.shrinkage_allowance_pct}%)</td>
                                    <td>{fc.effective_date}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>

            {/* Looms & Defect Codes side-by-side */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: '16px' }}>
                <div className="card" style={{ margin: 0 }}>
                    <h3 style={{ marginTop: 0 }}>4. Looms / Work Centers ({looms.length})</h3>
                    {canManageMasters && (
                        <form
                            onSubmit={(e) => {
                                e.preventDefault()
                                submitAction(
                                    () => API.post('/weaving/looms', loomForm),
                                    `Loom "${loomForm.loom_code}" added`,
                                    () => setLoomForm({ ...loomForm, loom_code: '', loom_name: '' })
                                )
                            }}
                            className="form-grid"
                            style={{ marginBottom: '10px' }}
                        >
                            <input className="input" placeholder="Loom Code (LM-01)" value={loomForm.loom_code} onChange={(e) => setLoomForm({ ...loomForm, loom_code: e.target.value })} required />
                            <input className="input" placeholder="Loom Name" value={loomForm.loom_name} onChange={(e) => setLoomForm({ ...loomForm, loom_name: e.target.value })} required />
                            <select className="input" value={loomForm.loom_type} onChange={(e) => setLoomForm({ ...loomForm, loom_type: e.target.value })}>
                                <option value="rapier">Rapier</option>
                                <option value="airjet">Airjet</option>
                                <option value="waterjet">Waterjet</option>
                                <option value="projectile">Projectile</option>
                                <option value="shuttle">Shuttle</option>
                                <option value="powerloom">Powerloom</option>
                            </select>
                            <button className="btn btn-primary" type="submit">Add Loom</button>
                        </form>
                    )}
                    <table className="detail-table">
                        <thead><tr><th>Code</th><th>Type</th><th>Active Order</th><th>Status</th></tr></thead>
                        <tbody>
                            {looms.map((l) => (
                                <tr key={l.loom_id}>
                                    <td><strong>{l.loom_code}</strong> ({l.loom_name})</td>
                                    <td>{l.loom_type}</td>
                                    <td>{l.active_order_number || 'Idle'}</td>
                                    <td>
                                        {canManageMasters ? (
                                            <select
                                                className="input"
                                                value={l.status}
                                                onChange={(e) => submitAction(
                                                    () => API.patch(`/weaving/looms/${l.loom_id}`, { status: e.target.value }),
                                                    `Loom ${l.loom_code} set to ${e.target.value}`
                                                )}
                                            >
                                                <option value="active">active</option>
                                                <option value="maintenance">maintenance</option>
                                                <option value="inactive">inactive</option>
                                            </select>
                                        ) : <StatusPill value={l.status} />}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>

                <div className="card" style={{ margin: 0 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <h3 style={{ marginTop: 0 }}>5. Defect Classifications ({defectCodes.length})</h3>
                        {canManageMasters && defectCodes.length === 0 && (
                            <button
                                className="btn btn-secondary"
                                type="button"
                                onClick={() => submitAction(
                                    () => API.post('/weaving/defect-codes/seed-defaults'),
                                    'Default grey-fabric defect codes seeded'
                                )}
                            >
                                Seed Standard Defects
                            </button>
                        )}
                    </div>
                    {canManageMasters && (
                        <form
                            onSubmit={(e) => {
                                e.preventDefault()
                                submitAction(
                                    () => API.post('/weaving/defect-codes', defectForm),
                                    `Defect "${defectForm.defect_code}" added`,
                                    () => setDefectForm({ defect_code: '', defect_name: '', severity: 'minor', default_points: 1 })
                                )
                            }}
                            className="form-grid"
                            style={{ marginBottom: '10px' }}
                        >
                            <input className="input" placeholder="Code" value={defectForm.defect_code} onChange={(e) => setDefectForm({ ...defectForm, defect_code: e.target.value })} required />
                            <input className="input" placeholder="Defect Name" value={defectForm.defect_name} onChange={(e) => setDefectForm({ ...defectForm, defect_name: e.target.value })} required />
                            <select className="input" value={defectForm.severity} onChange={(e) => setDefectForm({ ...defectForm, severity: e.target.value })}>
                                <option value="minor">minor</option>
                                <option value="major">major</option>
                                <option value="critical">critical</option>
                            </select>
                            <button className="btn btn-primary" type="submit">Add Defect</button>
                        </form>
                    )}
                    <table className="detail-table">
                        <thead><tr><th>Code</th><th>Description</th><th>Severity</th><th>Pts</th></tr></thead>
                        <tbody>
                            {defectCodes.map((d) => (
                                <tr key={d.defect_id}>
                                    <td><strong>{d.defect_code}</strong></td>
                                    <td>{d.defect_name}</td>
                                    <td><StatusPill value={d.severity} /></td>
                                    <td>{d.default_points}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    )
}
