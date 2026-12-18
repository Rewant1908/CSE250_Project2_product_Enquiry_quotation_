// scripts/backup-db.mjs
// Automated MariaDB backup script with gzip compression and 14-day retention pruning.
// Usage: npm run backup

import { execFile } from 'child_process'
import { promisify } from 'util'
import { mkdir, readdir, stat, unlink } from 'fs/promises'
import { createWriteStream } from 'fs'
import { createGzip } from 'zlib'
import { pipeline } from 'stream/promises'
import { Readable } from 'stream'
import { resolve } from 'path'

const execFileAsync = promisify(execFile)
const BACKUP_DIR = resolve(process.cwd(), 'backups')
const RETENTION_DAYS = Number(process.env.BACKUP_RETENTION_DAYS || 14)

async function main() {
    await mkdir(BACKUP_DIR, { recursive: true })
    const ts = new Date().toISOString().replace(/[:.]/g, '-')
    const outFile = resolve(BACKUP_DIR, `kt_impex_${ts}.sql.gz`)

    const host = process.env.DB_HOST || 'localhost'
    const port = String(process.env.DB_PORT || 3306)
    const user = process.env.DB_USER || 'root'
    const password = process.env.DB_PASSWORD || ''
    const database = process.env.DB_NAME || 'textile_erp'

    const args = ['-h', host, '-P', port, '-u', user, '--single-transaction', '--quick', database]
    const env = { ...process.env }
    if (password) env.MYSQL_PWD = password

    const bin = process.env.MYSQLDUMP_BIN || 'mysqldump'
    const { stdout } = await execFileAsync(bin, args, { env, maxBuffer: 64 * 1024 * 1024 })
    await pipeline(Readable.from([stdout]), createGzip(), createWriteStream(outFile))

    // Prune older backups beyond retention window
    const cutoff = Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000
    const entries = await readdir(BACKUP_DIR)
    let pruned = 0
    for (const file of entries) {
        if (!file.endsWith('.sql.gz')) continue
        const full = resolve(BACKUP_DIR, file)
        const s = await stat(full)
        if (s.mtimeMs < cutoff) {
            await unlink(full)
            pruned++
        }
    }
    console.log(`[backup] Created ${outFile} (pruned ${pruned} backups > ${RETENTION_DAYS}d)`)
}

main().catch((err) => {
    console.error('[backup] Failed:', err.message)
    process.exit(1)
})
