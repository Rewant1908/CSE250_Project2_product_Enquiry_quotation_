// queue/workers.js — BullMQ job processors (Milestone 1)
//
// startWorkers() is called by backend/worker.js (dedicated Railway service)
// or by server.js when RUN_WORKER_IN_PROCESS=true. Handlers are lazy-imported
// so this module stays cheap to load and free of circular imports.

import { Worker } from 'bullmq'
import logger     from '../logger.js'
import { QUEUES, JOBS, createConnection, scheduleRecurring } from './index.js'

// ── Handlers ─────────────────────────────────────────────────────────────────
export const handlers = {
    async [JOBS.NOTIFY_QUOTATION]({ to, template, logLabel, orgId }) {
        const { sendQuotationNotification } = await import('../services/whatsappService.js')
        await sendQuotationNotification(to, template || {}, orgId || null)
        logger.info({ to, orgId: orgId || 1 }, `[worker] WhatsApp notification sent (${logLabel || 'quotation'})`)
    },

    async [JOBS.WHATSAPP_INBOUND]({ body }) {
        const { handleInboundAsync } = await import('../routes/whatsapp.js')
        await handleInboundAsync(body)
    },

    async [JOBS.RECALCULATE_SPEEDS]() {
        const { recalculateSpeeds } = await import('../routes/operations.js')
        const { flush }             = await import('../cache.js')
        const { default: pool }     = await import('../db.js')

        const orgs = await pool.query(`SELECT organization_id FROM organizations WHERE is_active = 1`)
        let totalUpdated = 0
        for (const org of orgs) {
            const oid = Number(org.organization_id)
            totalUpdated += Number(await recalculateSpeeds(oid) || 0)
            await flush(`t:${oid}:thans:*`).catch(() => {})
            await flush(`t:${oid}:dashboard`).catch(() => {})
        }

        // Sweep overdue invoices across active organizations
        const overdueRes = await pool.query(
            `UPDATE invoices SET status = 'overdue', updated_at = NOW()
             WHERE status IN ('unpaid', 'partial') AND due_date < CURDATE()`
        )
        await flush('thans:*').catch(() => {})
        await flush('dashboard').catch(() => {})
        logger.info(
            { orgs: orgs.length, updated: totalUpdated, markedOverdue: Number(overdueRes?.affectedRows || 0) },
            '[worker] movement speeds recalculated & overdue invoices swept'
        )
        return { orgs: orgs.length, updated: totalUpdated, markedOverdue: Number(overdueRes?.affectedRows || 0) }
    },
}

async function processJob(job) {
    const handler = handlers[job.name]
    if (!handler) throw new Error(`No handler for job '${job.name}'`)
    return handler(job.data || {})
}

// ── Lifecycle ────────────────────────────────────────────────────────────────
/**
 * startWorkers({ concurrency }) → { close(): Promise<void> }
 */
export async function startWorkers({ concurrency = 5 } = {}) {
    const workers = [QUEUES.WHATSAPP, QUEUES.MAINTENANCE].map((name) => {
        const w = new Worker(name, processJob, {
            connection:  createConnection(),
            concurrency: name === QUEUES.MAINTENANCE ? 1 : concurrency,
        })
        w.on('failed', (job, err) =>
            logger.warn({ queue: name, job: job?.name, id: job?.id, attempts: job?.attemptsMade, err: err.message },
                '[worker] job failed'))
        w.on('error', (err) => logger.error({ queue: name, err: err.message }, '[worker] error'))
        return w
    })

    try {
        await scheduleRecurring()
        logger.info('[worker] recurring jobs scheduled')
    } catch (err) {
        logger.warn({ err: err.message }, '[worker] could not schedule recurring jobs')
    }

    logger.info({ queues: Object.values(QUEUES) }, '[worker] started')
    return {
        async close() {
            await Promise.allSettled(workers.map((w) => w.close()))
            logger.info('[worker] stopped')
        },
    }
}
