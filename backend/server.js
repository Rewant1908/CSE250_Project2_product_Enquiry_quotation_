/**
 * server.js — KT IMPEX API entry point
 *
 * Phase 7:  /api/admin/settings route registered
 * Phase 8:  /api/whatsapp route registered + rawBody middleware for Meta signature verification
 * Phase 9:  /api/dealers route registered (dealer profile endpoints)
 * Milestone 1: Zod-validated config, auth rate limiter, /ready endpoint, BullMQ worker lifecycle,
 *              graceful shutdown, and sanitized CORS origins.
 *
 * rawBody fix: captured via express.json({ verify }) so the stream is only consumed
 * once. The previous approach (manual stream listener before express.json) drained
 * the body stream before express.json could parse it, leaving req.body undefined.
 */
import express       from 'express';
import cors          from 'cors';
import helmet        from 'helmet';
import rateLimit     from 'express-rate-limit';
import logger        from './logger.js';
import pool          from './db.js';
import config        from './config.js';
import * as cache    from './cache.js';
import { closeQueues } from './queue/index.js';

// ── Routes ────────────────────────────────────────────────────────────────
import authRouter       from './routes/auth.js';
import operationsRouter from './routes/operations.js';
import salesRouter      from './routes/sales.js';
import retailersRouter  from './routes/retailers.js';
import suppliersRouter  from './routes/suppliers.js';
import productsRouter   from './routes/products.js';
import agentRouter      from './routes/agents.js';
import settingsRouter   from './routes/settings.js';
import analyticsRouter  from './routes/analytics.js';
import balesRouter      from './routes/bales.js';
import quotationsRouter from './routes/quotations.js';
import whatsappRouter   from './routes/whatsapp.js';
import dealersRouter    from './routes/dealers.js';
import agentChatRouter  from './routes/agentChat.js';
import ordersRouter     from './routes/orders.js';
import invoicesRouter   from './routes/invoices.js';
import saasRouter       from './routes/saas.js';
import weavingRouter    from './routes/weaving.js';
import processingRouter from './routes/processing.js';
import setupRouter      from './routes/setup.js';
import floorRouter      from './routes/floor.js';
import { tenantMiddleware } from './middleware/tenantMiddleware.js';
import { createTenantRateLimiter } from './middleware/tenantRateLimiter.js';

// ── App ───────────────────────────────────────────────────────────────────
const app  = express();
const PORT = config.port;

// Trust reverse proxies (Railway / Vercel / Nginx)
app.set('trust proxy', config.trustProxy);

// ── Security ───────────────────────────────────────────────────────────
app.use(helmet({ contentSecurityPolicy: false }));

// ── Body parsing ───────────────────────────────────────────────────────
app.use(express.json({
    limit: '2mb',
    verify: (req, _res, buf) => { req.rawBody = buf; },
}));
app.use(express.urlencoded({ extended: true }));

// ── CORS ───────────────────────────────────────────────────────────────────
const allowedOrigins = config.cors.allowedOrigins;
app.use(cors({
    origin: (origin, cb) => {
        if (!origin || allowedOrigins.includes(origin)) {
            return cb(null, true);
        }
        logger.warn({ origin }, 'CORS blocked request');
        return cb(new Error('CORS origin not allowed'));
    },
    credentials: true,
}));

// ── Rate limiting ───────────────────────────────────────────────────────────
const globalLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: config.isTest ? 50000 : config.rateLimit.global,
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => req.path === '/health' || req.path === '/ready',
    message: { error: 'Too many requests, please try again later', code: 'RATE_LIMITED' },
});
app.use(globalLimiter);

const authLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: config.rateLimit.auth,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many authentication attempts, please try again later' },
});

// ── Multi-Tenancy Context & Per-Tenant Rate Limiter ──────────────────────────
app.use(tenantMiddleware);
app.use('/api', createTenantRateLimiter());

// ── Mount routes ─────────────────────────────────────────────────────────────
app.use('/api/auth',                   authLimiter, authRouter);
app.use('/api/analytics',              analyticsRouter);
app.use('/api/bales',                  balesRouter);
app.use('/api/quotations',             quotationsRouter);
app.use('/api/transactions',           salesRouter);
app.use('/api/retailers',              retailersRouter);
app.use('/api/suppliers',              suppliersRouter);
app.use('/api/products',               productsRouter);
app.use('/api/agents',                 agentRouter);
app.use('/api/admin/settings',         settingsRouter);
app.use('/api/admin',                  operationsRouter);
app.use('/api/operations',             operationsRouter);
app.use('/api/thans',                  operationsRouter);
app.use('/api/inventory',              operationsRouter);
app.use('/api/whatsapp',               whatsappRouter);
app.use('/webhooks/whatsapp',          whatsappRouter);
app.use('/api/dealers',                dealersRouter);
app.use('/api/agents/user-chat',       agentChatRouter);
app.use('/api/orders',                 ordersRouter);
app.use('/api/invoices',               invoicesRouter);
app.use('/api/saas',                   saasRouter);
app.use('/api/weaving',                weavingRouter);
app.use('/api/processing',             processingRouter);
app.use('/api/setup',                  setupRouter);
app.use('/api/floor',                  floorRouter);

// ── Health & Readiness ──────────────────────────────────────────────────────
app.get('/health', (_req, res) => res.json({
    status: 'ok',
    uptime: process.uptime(),
    ts: new Date().toISOString(),
}));

app.get('/ready', async (_req, res) => {
    const checks = { db: false, redis: false };
    let conn;
    try {
        conn = await pool.getConnection();
        await conn.query('SELECT 1');
        checks.db = true;
    } catch (err) {
        logger.warn({ err: err.message }, '[ready] DB check failed');
    } finally {
        if (conn) conn.release();
    }

    checks.redis = cache.isReady();

    const isReady = checks.db && (config.redis.cacheEnabled ? checks.redis : true);
    const statusCode = isReady ? 200 : 503;
    res.status(statusCode).json({
        status: isReady ? 'ready' : 'not_ready',
        checks,
        ts: new Date().toISOString(),
    });
});

// ── 404 ─────────────────────────────────────────────────────────────────────
app.use((_req, res) => res.status(404).json({ error: 'Route not found' }));

// ── Global error handler ─────────────────────────────────────────────────────
app.use((err, req, res, _next) => {
    if (err.message === 'CORS origin not allowed') {
        return res.status(403).json({ error: 'CORS origin not allowed' });
    }
    logger.error({
        err,
        orgId: req.orgId || null,
        userId: req.user?.user_id || null,
        method: req.method,
        path: req.originalUrl,
    }, 'Unhandled error');
    res.status(500).json({ error: 'Internal server error' });
});

// ── Start ───────────────────────────────────────────────────────────────────
async function start() {
    let conn;
    try {
        conn = await pool.getConnection();
        await conn.query('SELECT 1');
    } finally {
        if (conn) conn.release();
    }

    let workerHandle = null;
    if (config.worker.inProcess && cache.isReady()) {
        try {
            const { startWorkers } = await import('./queue/workers.js');
            workerHandle = await startWorkers();
        } catch (workerErr) {
            logger.error({ err: workerErr }, 'Failed to start in-process background worker');
        }
    } else {
        // Fallback cron if worker is not in-process or Redis is unavailable
        const { recalculateSpeeds } = await import('./routes/operations.js');
        const { flush }             = await import('./cache.js');

        setInterval(async () => {
            try {
                const n = await recalculateSpeeds();
                await flush('thans:*');
                await flush('dashboard');
                logger.info({ updated: n }, '[cron] movement speeds recalculated');
            } catch (err) {
                logger.error({ err }, '[cron] recalculateSpeeds failed');
            }
        }, 24 * 60 * 60 * 1000);
    }

    const server = app.listen(PORT, () => {
        logger.info({ port: String(PORT), origins: allowedOrigins }, 'KT IMPEX API started');
    });

    let shuttingDown = false;
    async function gracefulShutdown(signal) {
        if (shuttingDown) return;
        shuttingDown = true;
        logger.info({ signal }, 'Shutting down HTTP server gracefully...');

        const forceTimer = setTimeout(() => {
            logger.error('Graceful shutdown timed out, forcing exit');
            process.exit(1);
        }, config.shutdownTimeoutMs);
        forceTimer.unref();

        server.close(async (err) => {
            if (err) {
                logger.error({ err }, 'Error closing HTTP server');
            }
            try {
                if (workerHandle) {
                    await workerHandle.close();
                }
                await closeQueues();
                await pool.end();
                await cache.quit();
                logger.info('API server stopped cleanly');
                process.exit(0);
            } catch (cleanupErr) {
                logger.error({ err: cleanupErr }, 'Error during resource cleanup');
                process.exit(1);
            }
        });
    }

    process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
    process.on('SIGINT', () => gracefulShutdown('SIGINT'));
}

start().catch(err => {
    logger.error({ err }, 'Fatal startup error');
    process.exit(1);
});

export default app;
