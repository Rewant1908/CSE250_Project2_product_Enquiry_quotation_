// migrations/runner.js — versioned schema migrations (Milestone 1)
//
// Usage:
//   npm run migrate            → apply all pending migrations
//   npm run migrate:status     → list applied / pending migrations
//
// On Railway set the service "Pre-deploy command" to `npm run migrate` so the
// schema is upgraded exactly once per deploy, before new replicas start.
//
// Conventions
//   backend/migrations/NNN_description.sql  — plain SQL; supports the mysql-CLI
//                                             `DELIMITER` directive for triggers
//   backend/migrations/NNN_description.js   — export async function up(conn, ctx)
//
//   - Files run in lexical order and each is recorded in `schema_migrations`.
//   - Applied files must never be edited (a checksum mismatch is reported).
//   - MariaDB auto-commits DDL, so write migrations to be re-runnable
//     (CREATE TABLE IF NOT EXISTS, ADD COLUMN IF NOT EXISTS, …).
//   - A named DB lock (GET_LOCK) prevents two replicas migrating at once.
//   - 001_baseline is *adopted* (recorded, not executed) on databases that
//     already contain the application tables.

import { createConnection } from 'mariadb'
import { readdir, readFile } from 'fs/promises'
import { createHash }        from 'crypto'
import { resolve, dirname }  from 'path'
import { fileURLToPath, pathToFileURL } from 'url'

const __dirname      = dirname(fileURLToPath(import.meta.url))
export const MIGRATIONS_DIR = __dirname
const LOCK_NAME      = 'schema_migrations_lock'
const LOCK_TIMEOUT_S = 120
const BASELINE       = '001_baseline'

// ── SQL splitting (DELIMITER aware) ──────────────────────────────────────────
/**
 * splitSqlStatements(sql) → string[]
 * Splits a SQL script into individual statements, honouring the mysql CLI
 * `DELIMITER xx` directive (used for trigger/procedure bodies). A statement
 * ends when a line ends with the current delimiter. `--` comment lines and
 * blank lines between statements are dropped.
 */
export function splitSqlStatements(sql) {
    const statements = []
    let delimiter    = ';'
    let buf          = []

    for (const rawLine of sql.replace(/\r\n/g, '\n').split('\n')) {
        const line    = rawLine.replace(/\s+$/, '')
        const trimmed = line.trim()

        const delim = trimmed.match(/^DELIMITER\s+(\S+)$/i)
        if (delim) { delimiter = delim[1]; continue }

        if (buf.length === 0 && (trimmed === '' || trimmed.startsWith('--'))) continue

        if (trimmed.endsWith(delimiter)) {
            buf.push(line.slice(0, line.lastIndexOf(delimiter)))
            const stmt = buf.join('\n').trim()
            if (stmt) statements.push(stmt)
            buf = []
        } else {
            buf.push(line)
        }
    }
    const tail = buf.join('\n').trim()
    if (tail && !/^(--[^\n]*\n?)*$/.test(tail)) statements.push(tail)
    return statements
}

// ── Helpers ──────────────────────────────────────────────────────────────────
const checksum = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16)

export async function listMigrationFiles(dir = MIGRATIONS_DIR) {
    const entries = await readdir(dir)
    return entries
        .filter((f) => /^\d{3,}_[\w-]+\.(sql|js)$/.test(f))
        .sort()
        .map((file) => ({ file, version: file.replace(/\.(sql|js)$/, ''), path: resolve(dir, file) }))
}

async function ensureTable(conn) {
    await conn.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
            version     VARCHAR(255) NOT NULL PRIMARY KEY,
            checksum    VARCHAR(64)  NOT NULL,
            mode        ENUM('applied','adopted') NOT NULL DEFAULT 'applied',
            applied_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
            duration_ms INT          NOT NULL DEFAULT 0
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
}

async function appliedMap(conn) {
    const rows = await conn.query('SELECT version, checksum, mode, applied_at FROM schema_migrations')
    return new Map(rows.map((r) => [r.version, r]))
}

async function hasApplicationTables(conn) {
    const [row] = await conn.query(
        `SELECT COUNT(*) AS n FROM information_schema.tables
          WHERE table_schema = DATABASE() AND table_name = 'users'`)
    return Number(row.n) > 0
}

async function connect(connOptions) {
    let opts = connOptions
    if (!opts) {
        const { default: config } = await import('../config.js')
        opts = {
            host: config.db.host, port: config.db.port, user: config.db.user,
            password: config.db.password, database: config.db.database,
        }
    }
    return createConnection({ ...opts, bigIntAsNumber: true, multipleStatements: false })
}

// ── Public API ───────────────────────────────────────────────────────────────

/**
 * migrate({ connOptions?, dir?, log? }) → { applied: string[], adopted: string[] }
 */
export async function migrate({ connOptions, dir = MIGRATIONS_DIR, log = console.log } = {}) {
    const conn = await connect(connOptions)
    const result = { applied: [], adopted: [] }
    try {
        const [lock] = await conn.query('SELECT GET_LOCK(?, ?) AS got', [LOCK_NAME, LOCK_TIMEOUT_S])
        if (Number(lock.got) !== 1) throw new Error('Could not acquire migration lock (another migration running?)')

        try {
            await ensureTable(conn)
            const files = await listMigrationFiles(dir)
            let applied = await appliedMap(conn)

            // Adopt the baseline on pre-existing databases.
            const baseline = files.find((f) => f.version === BASELINE)
            if (baseline && !applied.has(BASELINE) && (await hasApplicationTables(conn))) {
                const text = await readFile(baseline.path, 'utf-8')
                await conn.query(
                    'INSERT INTO schema_migrations (version, checksum, mode) VALUES (?, ?, ?)',
                    [BASELINE, checksum(text), 'adopted'])
                result.adopted.push(BASELINE)
                log(`[migrate] adopted ${BASELINE} (existing schema detected)`)
                applied = await appliedMap(conn)
            }

            for (const m of files) {
                const text = await readFile(m.path, 'utf-8')
                const sum  = checksum(text)
                const prev = applied.get(m.version)
                if (prev) {
                    if (prev.checksum !== sum) {
                        log(`[migrate] WARNING ${m.file} changed after being applied (checksum mismatch)`)
                    }
                    continue
                }

                const started = Date.now()
                log(`[migrate] applying ${m.file} …`)
                if (m.file.endsWith('.sql')) {
                    for (const stmt of splitSqlStatements(text)) await conn.query(stmt)
                } else {
                    const mod = await import(pathToFileURL(m.path).href)
                    if (typeof mod.up !== 'function') throw new Error(`${m.file} must export async function up(conn)`)
                    await mod.up(conn, { log })
                }
                const ms = Date.now() - started
                await conn.query(
                    'INSERT INTO schema_migrations (version, checksum, mode, duration_ms) VALUES (?, ?, ?, ?)',
                    [m.version, sum, 'applied', ms])
                result.applied.push(m.version)
                log(`[migrate] applied  ${m.file} (${ms} ms)`)
            }
            if (!result.applied.length && !result.adopted.length) log('[migrate] schema is up to date')
        } finally {
            await conn.query('SELECT RELEASE_LOCK(?)', [LOCK_NAME]).catch(() => {})
        }
    } finally {
        await conn.end()
    }
    return result
}

/** status({ connOptions?, dir? }) → [{ version, state, applied_at? }] */
export async function status({ connOptions, dir = MIGRATIONS_DIR } = {}) {
    const conn = await connect(connOptions)
    try {
        await ensureTable(conn)
        const applied = await appliedMap(conn)
        const files   = await listMigrationFiles(dir)
        return files.map((f) => {
            const a = applied.get(f.version)
            return a
                ? { version: f.version, state: a.mode, applied_at: a.applied_at }
                : { version: f.version, state: 'pending' }
        })
    } finally {
        await conn.end()
    }
}

// ── CLI ──────────────────────────────────────────────────────────────────────
const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
    const cmd = process.argv[2] || 'up'
    const run = cmd === 'status'
        ? status().then((rows) => console.table(rows))
        : migrate()
    run.then(() => process.exit(0)).catch((err) => {
        console.error('[migrate] FAILED:', err.message)
        process.exit(1)
    })
}
