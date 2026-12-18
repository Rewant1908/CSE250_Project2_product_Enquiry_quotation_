import { useEffect, useState } from 'react'
import API from '../api'

const emptyForm = {
    product_name: '', category: '', base_price: '',
    hsn_code: '', min_order_qty: '1', bale_price: '', cut_price: ''
}

export default function AdminProductManager({ user }) {
    const [products, setProducts] = useState([])
    const [form, setForm]         = useState(emptyForm)
    const [editId, setEditId]     = useState(null)
    const [toast, setToast]       = useState(null)

    const load = () =>
        API.get('/products').then(r => setProducts(r.data))

    useEffect(() => { load() }, [])

    const showToast = (msg, type) => {
        setToast({ msg, type })
        setTimeout(() => setToast(null), 3500)
    }

    const handleSave = async () => {
        if (!form.product_name || !form.category || !form.base_price)
            return showToast('All fields are required', 'error')
        try {
            const payload = {
                ...form,
                base_price: parseFloat(form.base_price),
                min_order_qty: form.min_order_qty ? parseFloat(form.min_order_qty) : 1,
                bale_price: form.bale_price ? parseFloat(form.bale_price) : null,
                cut_price: form.cut_price ? parseFloat(form.cut_price) : null,
                user_id: user?.user_id
            }
            const res = editId
                ? await API.put(`/products/${editId}`, payload)
                : await API.post('/products', payload)
            const data = res.data
            if (data.success || data.product_id) {
                showToast(editId ? 'Product updated!' : 'Product added!', 'success')
                setForm(emptyForm)
                setEditId(null)
                load()
            } else {
                showToast(data.error || 'Failed', 'error')
            }
        } catch (err) {
            showToast(err.response?.data?.error || 'Request failed', 'error')
        }
    }

    const handleEdit = (p) => {
        setEditId(p.product_id)
        setForm({
            product_name: p.product_name,
            category: p.category,
            base_price: p.base_price,
            hsn_code: p.hsn_code || '',
            min_order_qty: p.min_order_qty != null ? String(p.min_order_qty) : '1',
            bale_price: p.bale_price != null ? String(p.bale_price) : '',
            cut_price: p.cut_price != null ? String(p.cut_price) : '',
        })
    }

    const handleDelete = async (id) => {
        if (!confirm('Delete this product?')) return
        try {
            await API.delete(`/products/${id}`, { params: { user_id: user?.user_id } })
            showToast('Product deleted', 'success')
            load()
        } catch (err) {
            const msg  = err.response?.data?.error || 'Delete failed'
            const isFK = msg.includes('foreign key') || msg.includes('a referenced row')
            showToast(
                isFK ? 'Cannot delete: this product is used in existing quotations.' : `Error: ${msg}`,
                'error'
            )
        }
    }

    return (
        <div className="card">
            <h2>Manage Products & Pricing</h2>
            {toast && <div className={`toast toast-${toast.type}`}>{toast.msg}</div>}

            <div className="form-grid" style={{ marginBottom: '20px' }}>
                <div className="form-group">
                    <label>Product Name</label>
                    <input placeholder="e.g. Premium Wool" value={form.product_name}
                        onChange={e => setForm({ ...form, product_name: e.target.value })} />
                </div>
                <div className="form-group">
                    <label>Category</label>
                    <select value={form.category} onChange={e => setForm({ ...form, category: e.target.value })}>
                        <option value="">Select Category</option>
                        <option value="Suiting">Suiting</option>
                        <option value="Shirting">Shirting</option>
                        <option value="Dress Material">Dress Material</option>
                        <option value="Furnishing">Furnishing</option>
                        <option value="Denim">Denim</option>
                        <option value="Knitwear">Knitwear</option>
                        <option value="Cotton">Cotton</option>
                        <option value="Synthetic">Synthetic</option>
                        <option value="Printed">Printed</option>
                    </select>
                </div>
                <div className="form-group">
                    <label>Than Rate / Base Price (NPR/m)</label>
                    <input type="number" placeholder="e.g. 450" value={form.base_price}
                        onChange={e => setForm({ ...form, base_price: e.target.value })} />
                </div>
                <div className="form-group">
                    <label>Bale Rate (NPR/m)</label>
                    <input type="number" placeholder="Bulk bale rate" value={form.bale_price}
                        onChange={e => setForm({ ...form, bale_price: e.target.value })} />
                </div>
                <div className="form-group">
                    <label>Cut-Piece Rate (NPR/m)</label>
                    <input type="number" placeholder="Small cut rate" value={form.cut_price}
                        onChange={e => setForm({ ...form, cut_price: e.target.value })} />
                </div>
                <div className="form-group">
                    <label>HSN Code</label>
                    <input placeholder="e.g. 5208" value={form.hsn_code}
                        onChange={e => setForm({ ...form, hsn_code: e.target.value })} />
                </div>
                <div className="form-group">
                    <label>MOQ (meters)</label>
                    <input type="number" min="1" step="0.5" placeholder="1" value={form.min_order_qty}
                        onChange={e => setForm({ ...form, min_order_qty: e.target.value })} />
                </div>
                <div className="form-group" style={{ justifyContent: 'flex-end' }}>
                    <label>&nbsp;</label>
                    <div style={{ display: 'flex', gap: '8px' }}>
                        <button className="btn btn-primary" onClick={handleSave}>
                            {editId ? 'Update' : 'Add Product'}
                        </button>
                        {editId && (
                            <button className="btn btn-logout" onClick={() => { setEditId(null); setForm(emptyForm) }}>
                                Cancel
                            </button>
                        )}
                    </div>
                </div>
            </div>

            <table>
                <thead>
                <tr><th>ID</th><th>Product</th><th>Category</th><th>HSN</th><th>MOQ</th><th>Bale / Than / Cut (NPR/m)</th><th>Actions</th></tr>
                </thead>
                <tbody>
                {products.map(p => (
                    <tr key={p.product_id}>
                        <td>#{p.product_id}</td>
                        <td>{p.product_name}</td>
                        <td><span className={`badge badge-${p.category?.toLowerCase().replace(' ', '-')}`}>{p.category}</span></td>
                        <td style={{ fontFamily: 'monospace', fontSize: 12 }}>{p.hsn_code || '—'}</td>
                        <td>{Number(p.min_order_qty || 1).toFixed(0)} m</td>
                        <td className="price-accent" style={{ fontSize: 13 }}>
                            <span>{p.bale_price ? `${Number(p.bale_price).toFixed(0)}` : '—'}</span>
                            {' / '}
                            <strong>{Number(p.base_price).toFixed(2)}</strong>
                            {' / '}
                            <span>{p.cut_price ? `${Number(p.cut_price).toFixed(0)}` : '—'}</span>
                        </td>
                        <td style={{ display: 'flex', gap: '8px' }}>
                            <button className="btn btn-accept" onClick={() => handleEdit(p)}>Edit</button>
                            <button className="btn btn-decline" onClick={() => handleDelete(p.product_id)}>Delete</button>
                        </td>
                    </tr>
                ))}
                </tbody>
            </table>
        </div>
    )
}
