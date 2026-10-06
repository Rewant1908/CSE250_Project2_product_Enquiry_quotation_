// backend/worker.js — Standalone background worker process
//
// Run as a separate service on Railway via `npm run worker`
// when RUN_WORKER_IN_PROCESS=false.

import logger from './logger.js';
import pool from './db.js';
import * as cache from './cache.js';
import { startWorkers } from './queue/workers.js';
import { closeQueues } from './queue/index.js';
import config from './config.js';

async function main() {
    logger.info('Starting KT Impex background worker process...');

    // Verify DB connectivity
    let conn;
    try {
        conn = await pool.getConnection();
        await conn.query('SELECT 1');
    } finally {
        if (conn) conn.release();
    }

    const workerHandle = await startWorkers();

    let stopping = false;
    async function shutdown(signal) {
        if (stopping) return;
        stopping = true;
        logger.info({ signal }, 'Stopping background worker...');

        const timer = setTimeout(() => {
            logger.error('Shutdown timed out, forcefully exiting');
            process.exit(1);
        }, config.shutdownTimeoutMs);
        timer.unref();

        try {
            await workerHandle.close();
            await closeQueues();
            await pool.end();
            await cache.quit();
            logger.info('Background worker stopped cleanly');
            process.exit(0);
        } catch (err) {
            logger.error({ err }, 'Error during background worker shutdown');
            process.exit(1);
        }
    }

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
    logger.error({ err }, 'Fatal error starting worker');
    process.exit(1);
});
