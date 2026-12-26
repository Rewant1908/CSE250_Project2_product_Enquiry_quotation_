export const metres = (v) => `${Number(v || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })} m`
export const money = (v) => (v === null || v === undefined ? '—' : Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }))
export const errorText = (err) => err?.response?.data?.error || 'Could not reach the server. Try again.'
export const newKey = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`
