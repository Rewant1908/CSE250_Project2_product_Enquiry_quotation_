// tests/load/k6-erp-smoke.js
// k6 Load & Reliability Test for Textile SaaS ERP
// Run: k6 run -e BASE_URL=http://localhost:5000 -e AUTH_TOKEN=<jwt> tests/load/k6-erp-smoke.js

import http from 'k6/http'
import { check, sleep } from 'k6'

export const options = {
    stages: [
        { duration: '15s', target: 10 },
        { duration: '30s', target: 25 },
        { duration: '15s', target: 0 },
    ],
    thresholds: {
        http_req_failed:   ['rate<0.02'],
        http_req_duration: ['p(95)<600'],
    },
}

const BASE = __ENV.BASE_URL || 'http://127.0.0.1:5000'
const TOKEN = __ENV.AUTH_TOKEN || ''

export default function () {
    const h = http.get(`${BASE}/health`)
    check(h, { 'health 200': (r) => r.status === 200 })

    if (TOKEN) {
        const headers = { Authorization: `Bearer ${TOKEN}` }
        const prod = http.get(`${BASE}/api/products`, { headers })
        check(prod, { 'products 200': (r) => r.status === 200 })

        const quotes = http.get(`${BASE}/api/quotations`, { headers })
        check(quotes, { 'quotations 200': (r) => r.status === 200 })
    }
    sleep(0.5)
}
