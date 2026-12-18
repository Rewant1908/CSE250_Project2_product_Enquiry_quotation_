// config.js — single source of truth for runtime configuration
//
// Milestone 1 (SaaS roadmap): every module reads settings from here instead of
// touching process.env directly. Values are validated with zod at import time.
//
//   production  → invalid/missing critical values abort startup (fail fast)
//   dev / test  → safe local defaults are used and a warning is printed
//
// dotenv is loaded before any import via `node --import ./backend/load-env.js`.

import { z } from 'zod'

const bool = (def) =>
    z.preprocess(
        (v) => (v === undefined || v === '' ? def : ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase())),
        z.boolean()
    )

const int = (def) =>
    z.preprocess((v) => (v === undefined || v === '' ? def : Number(v)), z.number().int().positive())

const csv = z.preprocess(
    (v) => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : []),
    z.array(z.string().url())
)

const DEV_JWT_SECRET = 'dev-only-insecure-jwt-secret-do-not-use-in-production'

const LOCAL_ORIGINS = [
    'http://localhost:5173', 'http://127.0.0.1:5173',
    'http://localhost:5174', 'http://127.0.0.1:5174',
    'http://localhost:3000', 'http://127.0.0.1:3000',
    'http://127.0.0.1:5500',
]

const schema = z.object({
    NODE_ENV:        z.enum(['development', 'test', 'production']).default('development'),
    PORT:            int(5000),

    DB_HOST:         z.string().default('localhost'),
    DB_PORT:         int(3306),
    DB_USER:         z.string().default('root'),
    DB_PASSWORD:     z.string().default(''),
    DB_NAME:         z.string().default('kt_impex'),
    DB_POOL_SIZE:    int(10),

    JWT_SECRET:      z.string().optional(),
    JWT_EXPIRES_IN:  z.string().default('8h'),
    PASSWORD_MIN_LENGTH: int(8),

    REDIS_URL:       z.string().default('redis://127.0.0.1:6379'),
    CACHE_ENABLED:   bool(true),

    // Comma-separated list of extra allowed origins (e.g. the Vercel URL).
    // ALLOWED_ORIGIN (singular) is still accepted for backwards compatibility.
    ALLOWED_ORIGINS: csv,
    ALLOWED_ORIGIN:  z.string().optional(),
    FRONTEND_URL:    z.string().default('http://localhost:5173'),

    RATE_LIMIT_GLOBAL: int(3000),  // per 15 minutes per IP (SPA opens multi-request tabs)
    RATE_LIMIT_AUTH:   int(10),    // per minute per IP

    // Background jobs: run the BullMQ worker inside the API process.
    // true  → single Railway service (simple, default)
    // false → run `npm run worker` as a separate Railway service
    RUN_WORKER_IN_PROCESS: bool(true),

    TRUST_PROXY:     int(1),       // Railway / Vercel sit behind one proxy hop
    SHUTDOWN_TIMEOUT_MS: int(15000),
})

function load() {
    const parsed = schema.safeParse(process.env)
    if (!parsed.success) {
        const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n')
        throw new Error(`Invalid environment configuration:\n${issues}`)
    }
    const env    = parsed.data
    const isProd = env.NODE_ENV === 'production'
    const errors = []

    // ── JWT secret ────────────────────────────────────────────────────────────
    let jwtSecret = env.JWT_SECRET
    if (!jwtSecret || jwtSecret.length < 32) {
        if (isProd) errors.push('JWT_SECRET must be set and at least 32 characters in production')
        else {
            jwtSecret = jwtSecret || DEV_JWT_SECRET
            if (env.NODE_ENV !== 'test') {
                console.warn('[config] JWT_SECRET missing or short — using an insecure dev secret')
            }
        }
    }

    // ── CORS ──────────────────────────────────────────────────────────────────
    const extra = [...env.ALLOWED_ORIGINS]
    if (env.ALLOWED_ORIGIN) extra.push(env.ALLOWED_ORIGIN.trim())
    const allowedOrigins = isProd ? extra : [...new Set([...LOCAL_ORIGINS, ...extra])]
    if (isProd && allowedOrigins.length === 0) {
        errors.push('ALLOWED_ORIGINS must list at least one frontend origin in production')
    }

    if (isProd && !env.DB_PASSWORD) errors.push('DB_PASSWORD must be set in production')

    if (errors.length) {
        throw new Error(`Invalid production configuration:\n${errors.map((e) => `  - ${e}`).join('\n')}`)
    }

    return Object.freeze({
        env:    env.NODE_ENV,
        isProd,
        isTest: env.NODE_ENV === 'test',
        port:   env.PORT,
        db: Object.freeze({
            host:     env.DB_HOST,
            port:     env.DB_PORT,
            user:     env.DB_USER,
            password: env.DB_PASSWORD,
            database: env.DB_NAME,
            poolSize: env.DB_POOL_SIZE,
        }),
        auth: Object.freeze({
            jwtSecret,
            jwtExpiresIn:      env.JWT_EXPIRES_IN,
            passwordMinLength: env.PASSWORD_MIN_LENGTH,
        }),
        redis: Object.freeze({ url: env.REDIS_URL, cacheEnabled: env.CACHE_ENABLED }),
        cors:  Object.freeze({ allowedOrigins: Object.freeze(allowedOrigins) }),
        frontendUrl: env.FRONTEND_URL,
        rateLimit: Object.freeze({ global: env.RATE_LIMIT_GLOBAL, auth: env.RATE_LIMIT_AUTH }),
        worker: Object.freeze({ inProcess: env.RUN_WORKER_IN_PROCESS }),
        trustProxy: env.TRUST_PROXY,
        shutdownTimeoutMs: env.SHUTDOWN_TIMEOUT_MS,
    })
}

export { load as loadConfig }

const config = load()
export default config
