// backend/services/saasBillingService.js
// Nepal SaaS Subscription Billing (Khalti ePayment v2 / eSewa / Bank Transfer)

import crypto from 'crypto'
import { PLAN_LIMITS } from './usageMeterService.js'

export const PLAN_CATALOG = Object.freeze({
    starter: {
        id: 'starter',
        name: 'Starter',
        monthly_npr: 0,
        annual_npr: 0,
        max_users: PLAN_LIMITS.starter.max_users,
        max_ai_messages_mo: PLAN_LIMITS.starter.max_ai_messages_mo,
        features: ['Up to 10 seats', '500 AI msgs / month', 'Core Bale & Than ERP', 'Dealer Portal'],
    },
    growth: {
        id: 'growth',
        name: 'Growth',
        monthly_npr: 3500,
        annual_npr: 35000,
        max_users: PLAN_LIMITS.growth.max_users,
        max_ai_messages_mo: PLAN_LIMITS.growth.max_ai_messages_mo,
        features: ['Up to 35 seats', '2,500 AI msgs / month', 'WhatsApp Cloud Bot', 'Tax Register & POs'],
    },
    enterprise: {
        id: 'enterprise',
        name: 'Enterprise',
        monthly_npr: 9500,
        annual_npr: 95000,
        max_users: PLAN_LIMITS.enterprise.max_users,
        max_ai_messages_mo: PLAN_LIMITS.enterprise.max_ai_messages_mo,
        features: ['Up to 200 seats', '25,000 AI msgs / month', 'Audit Trail & JSON Export', 'Priority Support'],
    },
})

export function addDaysIso(startIso, days) {
    const dt = new Date(`${startIso}T00:00:00Z`)
    dt.setUTCDate(dt.getUTCDate() + days)
    return dt.toISOString().slice(0, 10)
}

export async function initiateGatewayPayment({ billingNumber, amount, orgName, gateway, returnUrl }) {
    if (gateway === 'khalti' && process.env.KHALTI_SECRET_KEY) {
        const endpoint = process.env.KHALTI_EPAYMENT_URL || 'https://khalti.com/api/v2/epayment/initiate/'
        const res = await fetch(endpoint, {
            method: 'POST',
            headers: {
                Authorization: `Key ${process.env.KHALTI_SECRET_KEY}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                return_url: returnUrl,
                website_url: returnUrl,
                amount: Math.round(Number(amount) * 100), // paisa
                purchase_order_id: billingNumber,
                purchase_order_name: `${orgName} SaaS Subscription`,
            }),
        })
        if (!res.ok) {
            const errBody = await res.text()
            throw new Error(`Khalti initiate error ${res.status}: ${errBody}`)
        }
        const data = await res.json()
        return { sandbox: false, pidx: data.pidx, payment_url: data.payment_url }
    }

    if (gateway === 'esewa' && process.env.ESEWA_SECRET_KEY) {
        const totalStr = Number(amount).toFixed(2)
        const productCode = process.env.ESEWA_MERCHANT_CODE || 'EPAYTEST'
        const msg = `total_amount=${totalStr},transaction_uuid=${billingNumber},product_code=${productCode}`
        const signature = crypto
            .createHmac('sha256', process.env.ESEWA_SECRET_KEY)
            .update(msg)
            .digest('base64')
        return {
            sandbox: false,
            pidx: billingNumber,
            esewa_payload: {
                total_amount: totalStr,
                transaction_uuid: billingNumber,
                product_code: productCode,
                signature,
            },
        }
    }

    // Sandbox/local fallback or bank transfer
    const pidx = gateway === 'bank_transfer'
        ? null
        : `${gateway.toUpperCase()}-SBX-${crypto.randomBytes(6).toString('hex').toUpperCase()}`
    return { sandbox: true, pidx, payment_url: null }
}

export async function lookupKhaltiStatus(pidx) {
    if (!process.env.KHALTI_SECRET_KEY) {
        return { status: 'Completed', transaction_id: `SBX-TXN-${Date.now()}` }
    }
    const endpoint = process.env.KHALTI_LOOKUP_URL || 'https://khalti.com/api/v2/epayment/lookup/'
    const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
            Authorization: `Key ${process.env.KHALTI_SECRET_KEY}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({ pidx }),
    })
    if (!res.ok) throw new Error(`Khalti lookup failed (${res.status})`)
    return await res.json()
}

export async function activateSubscriptionBilling(conn, orgId, billingRow, txnId = null) {
    const limits = PLAN_LIMITS[billingRow.plan] || PLAN_LIMITS.starter
    const expIso = billingRow.period_end instanceof Date
        ? billingRow.period_end.toISOString().slice(0, 10)
        : String(billingRow.period_end).slice(0, 10)
    await conn.query(
        `UPDATE saas_billing_invoices
         SET status = 'paid',
             gateway_txn_id = COALESCE(?, gateway_txn_id),
             paid_at = NOW()
         WHERE billing_id = ? AND organization_id = ?`,
        [txnId, billingRow.billing_id, orgId]
    )
    await conn.query(
        `UPDATE organizations
         SET plan               = ?,
             max_users          = ?,
             max_ai_messages_mo = ?,
             plan_expires_at    = ?
         WHERE organization_id = ?`,
        [
            billingRow.plan,
            limits.max_users,
            limits.max_ai_messages_mo,
            `${expIso} 23:59:59`,
            orgId,
        ]
    )
}
