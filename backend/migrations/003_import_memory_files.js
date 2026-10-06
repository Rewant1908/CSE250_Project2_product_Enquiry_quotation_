// 003_import_memory_files.js — one-time import of legacy *.MEMORY.md files
//
// Copies backend/memory/{agent}.MEMORY.md            → scope='project'
//        backend/memory/local/{agent}.MEMORY.md      → scope='local'
//        backend/memory/users/{user}/{agent}.MEMORY.md → scope='user'
// into the agent_memories table. Existing rows are never overwritten
// (INSERT IGNORE), so this is safe to run on any environment.

import { readdir, readFile } from 'fs/promises'
import { existsSync }        from 'fs'
import { resolve, dirname }  from 'path'
import { fileURLToPath }     from 'url'

const MEMORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../memory')
const SUFFIX      = '.MEMORY.md'

async function filesIn(dir) {
    if (!existsSync(dir)) return []
    const entries = await readdir(dir, { withFileTypes: true })
    return entries.filter((e) => e.isFile() && e.name.endsWith(SUFFIX)).map((e) => e.name)
}

async function subdirs(dir) {
    if (!existsSync(dir)) return []
    const entries = await readdir(dir, { withFileTypes: true })
    return entries.filter((e) => e.isDirectory()).map((e) => e.name)
}

export async function up(conn, { log = console.log } = {}) {
    const rows = []

    for (const f of await filesIn(MEMORY_ROOT)) {
        rows.push(['project', f.slice(0, -SUFFIX.length), 'system', resolve(MEMORY_ROOT, f)])
    }
    const localDir = resolve(MEMORY_ROOT, 'local')
    for (const f of await filesIn(localDir)) {
        rows.push(['local', f.slice(0, -SUFFIX.length), 'system', resolve(localDir, f)])
    }
    const usersDir = resolve(MEMORY_ROOT, 'users')
    for (const user of await subdirs(usersDir)) {
        for (const f of await filesIn(resolve(usersDir, user))) {
            rows.push(['user', f.slice(0, -SUFFIX.length), user, resolve(usersDir, user, f)])
        }
    }

    let imported = 0
    for (const [scope, agent, username, path] of rows) {
        const content = await readFile(path, 'utf-8')
        const res = await conn.query(
            `INSERT IGNORE INTO agent_memories (scope, agent_name, username, content)
             VALUES (?, ?, ?, ?)`,
            [scope, agent, username, content])
        imported += Number(res.affectedRows || 0)
    }
    log(`[migrate] imported ${imported}/${rows.length} memory file(s) into agent_memories`)
}
