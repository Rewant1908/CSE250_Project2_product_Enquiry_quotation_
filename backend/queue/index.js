// queue/index.js — BullMQ job queues (Milestone 1)
//
// Moves slow / retryable work out of the HTTP request path:
//   whatsapp     → 'notify-quotation' (template sends, retried with backoff)
//                  'inbound'          (process a Meta webhook payload)
//   maintenance  → 'recalculate-speeds' (daily, scheduled once cluster-wide)
//
// Producers call enqueue(). It returns false when Redis is unavailable so the
// caller can fall back to doing the work inline (local dev without Redis).
//
// Workers are started by backend/worker.js (separate Railway service) or
// inside the API process when RUN_WORKER_IN_PROCESS=true (default).

import { Queue } from 'bullmq'
import IORedis   from 'ioredis'
import config    from '../config.js'
import logger    from '../logger.js'
import * as cache from '../cache.js'

export const QUEUES = Object.freeze({
    WHATSAPP:    'whatsapp',
    MAINTENANCE: 'maintenance',
})

export const JOBS = Object.freeze({
    NOTIFY_QUOTATION:   'notify-quotation',
    WHATSAPP_INBOUND:   'inbound',
    RECALCULATE_SPEEDS: 'recalculate-speeds',
})

// Sensible defaults: retry with exponential backoff, keep a short history.
export const DEFAULT_JOB_OPTIONS = Object.freeze({
    attempts:         5,
    backoff:          { type: 'exponential', delay: 5000 },
    removeOnComplete: { age: 24 * 3600, count: 1000 },
    removeOnFail:     { age: 7 * 24 * 3600 },
})

/** BullMQ needs its own connections with maxRetriesPerRequest = null. */
export function createConnection() {
    return new IORedis(config.redis.url, {
        maxRetriesPerRequest: null,
        enableReadyCheck:     true,
        retryStrategy:        (times) => Math.min(times * 500, 10000),
    })
}

let connection = null
const queues   = new Map()

function getQueue(name) {
    if (!queues.has(name)) {
        connection ??= createConnection()
        connection.on?.('error', () => {}) // errors are surfaced by cache.js logging
        queues.set(name, new Queue(name, { connection, defaultJobOptions: DEFAULT_JOB_OPTIONS }))
    }
    return queues.get(name)
}

/** True when Redis is reachable (queue can accept jobs). */
export const queueAvailable = () => cache.isReady()

/**
 * enqueue(queueName, jobName, data, opts?) → Promise<boolean>
 * Resolves true when the job was queued, false when Redis is unavailable or
 * the add failed (caller should then run the work inline).
 */
export async function enqueue(queueName, jobName, data, opts = {}) {
    if (!queueAvailable()) return false
    try {
        await getQueue(queueName).add(jobName, data, opts)
        return true
    } catch (err) {
        logger.warn({ err: err.message, queueName, jobName }, '[queue] enqueue failed — falling back to inline')
        return false
    }
}

/**
 * scheduleRecurring() — registers repeatable jobs. upsertJobScheduler is
 * idempotent, so every replica can call it and the job still runs once per
 * interval across the whole cluster.
 */
export async function scheduleRecurring() {
    if (!queueAvailable()) return false
    await getQueue(QUEUES.MAINTENANCE).upsertJobScheduler(
        'daily-recalculate-speeds',
        { every: 24 * 60 * 60 * 1000 },
        { name: JOBS.RECALCULATE_SPEEDS, data: {}, opts: { attempts: 3 } }
    )
    return true
}

/** closeQueues() — graceful shutdown */
export async function closeQueues() {
    await Promise.allSettled([...queues.values()].map((q) => q.close()))
    queues.clear()
    if (connection) {
        try { await connection.quit() } catch { connection.disconnect() }
        connection = null
    }
}
