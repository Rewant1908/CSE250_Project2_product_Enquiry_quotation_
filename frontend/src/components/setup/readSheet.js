// Reads .xlsx or .csv into rows of cells. All checking happens on the server.

export function parseCsv(text) {
    const rows = [[]]
    let cell = ''
    let quoted = false
    const src = text.replace(/^\uFEFF/, '')
    const firstLine = src.slice(0, src.search(/\r|\n|$/))
    const sep = ['\t', ';', ','].find((s) => firstLine.includes(s)) || ','
    for (let i = 0; i < src.length; i++) {
        const c = src[i]
        if (quoted) {
            if (c === '"' && src[i + 1] === '"') { cell += '"'; i++ }
            else if (c === '"') quoted = false
            else cell += c
        } else if (c === '"' && cell === '') quoted = true
        else if (c === sep) { rows.at(-1).push(cell); cell = '' }
        else if (c === '\n' || c === '\r') {
            if (c === '\r' && src[i + 1] === '\n') i++
            rows.at(-1).push(cell); cell = ''; rows.push([])
        } else cell += c
    }
    rows.at(-1).push(cell)
    return rows
}

export async function readFile(file) {
    const name = file.name.toLowerCase()
    let rows
    if (name.endsWith('.csv')) rows = parseCsv(await file.text())
    else if (name.endsWith('.xlsx')) rows = await (await import('read-excel-file/browser')).readSheet(file)
    else throw new Error('Use an .xlsx or .csv file. In Excel choose Save As, then Excel Workbook.')
    const [header = [], ...body] = rows
    while (body.length && body.at(-1).every((c) => c === null || String(c).trim() === '')) body.pop()
    return { header: header.map((h) => h ?? ''), rows: body }
}

export function saveFile(name, content, type) {
    const url = URL.createObjectURL(new Blob([content], { type }))
    const a = document.createElement('a')
    a.href = url
    a.download = name
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export const toCsv = (rows) =>
    '\uFEFF' + rows.map((r) => r.map((c) => (/[",\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c)).join(',')).join('\r\n')
