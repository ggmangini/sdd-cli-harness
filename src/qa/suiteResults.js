import fsExtra from 'fs-extra'
import { join } from 'path'
import { createHash } from 'crypto'
import { parseResult } from './parsers/index.js'

const { pathExists, readFile, stat, readdir } = fsExtra

const MAX_FILES = 50
const FRESH_SLACK_MS = 2000

export function suiteRunId({ ticket = null, command = null, startedAt = null, implHash = null } = {}) {
  const digest = createHash('sha256')
    .update(JSON.stringify({ ticket, command, startedAt, implHash }))
    .digest('hex')
  return `sha256:${digest}`
}

// Glob mínimo (soporta `*`, `**`, `?` por segmento), acotado a `limit` archivos.
export async function globFiles(cwd, pattern, limit = MAX_FILES) {
  const norm = String(pattern ?? '').replace(/\\/g, '/').replace(/^\.\//, '')
  if (!norm) return []
  if (!norm.includes('*') && !norm.includes('?')) {
    return await pathExists(join(cwd, norm)) ? [norm] : []
  }
  const segments = norm.split('/')
  const results = []
  async function walk(rel, idx) {
    if (results.length >= limit) return
    if (idx >= segments.length) return
    const seg = segments[idx]
    if (seg === '**') {
      await walk(rel, idx + 1)
      const entries = await readdir(join(cwd, rel), { withFileTypes: true }).catch(() => [])
      for (const e of entries) {
        if (!e.isDirectory()) continue
        await walk(join(rel, e.name), idx)
      }
      return
    }
    const esc = seg.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')
    const re = new RegExp(`^${esc}$`)
    const entries = await readdir(join(cwd, rel), { withFileTypes: true }).catch(() => [])
    for (const e of entries) {
      if (!re.test(e.name)) continue
      const next = join(rel, e.name).replace(/\\/g, '/')
      if (idx === segments.length - 1) {
        if (e.isFile()) results.push(next)
      } else if (e.isDirectory()) {
        await walk(next, idx + 1)
      }
    }
  }
  await walk('', 0)
  return results.slice(0, limit)
}

// Lee y normaliza resultados de suite (M19.3). `fresh` exige
// `mtime >= started_at - 2s`; un archivo viejo no certifica. Varios archivos
// se fusionan por `name` (gana el último, se avisa).
export async function readSuiteResults({
  cwd = process.cwd(),
  file = null,
  files = null,
  format = 'junit',
  startedAt = null,
  ticket = null,
  command = null,
  implHash = null,
} = {}) {
  const patterns = files ?? (file ? [file] : [])
  const resolved = []
  for (const pattern of patterns) {
    for (const f of await globFiles(cwd, pattern)) {
      if (!resolved.includes(f)) resolved.push(f)
      if (resolved.length >= MAX_FILES) break
    }
    if (resolved.length >= MAX_FILES) break
  }

  const startedMs = startedAt ? Date.parse(startedAt) : null
  const byName = new Map()
  const warnings = []
  let fresh = resolved.length > 0
  let source = null

  for (const f of resolved.slice(0, MAX_FILES)) {
    const abs = join(cwd, f)
    const info = await stat(abs).catch(() => null)
    if (!info) continue
    if (startedMs != null && Number.isFinite(startedMs) && info.mtimeMs < startedMs - FRESH_SLACK_MS) {
      fresh = false
      warnings.push(`${f}: resultado viejo (no certifica)`)
      continue
    }
    const text = await readFile(abs, 'utf8').catch(() => '')
    let tests = []
    try {
      tests = parseResult(format, text)
    } catch (err) {
      warnings.push(`${f}: ${err.message}`)
      continue
    }
    source ??= f
    for (const test of tests) {
      if (byName.has(test.name)) warnings.push(`duplicado "${test.name}" en ${f}: gana el último`)
      byName.set(test.name, { ...test, source: f })
    }
  }

  const tests = [...byName.values()]
  const counts = { passed: 0, failed: 0, not_run: 0 }
  for (const test of tests) counts[test.status] = (counts[test.status] ?? 0) + 1

  return {
    suite_run_id: suiteRunId({ ticket, command, startedAt, implHash }),
    format,
    source,
    fresh,
    counts,
    tests,
    warnings,
  }
}

// Busca un test por nombre exacto, nombre normalizado y luego file+name (M19.3).
export function findTestResult(suiteResults, { name, file = null } = {}) {
  const tests = suiteResults?.tests ?? []
  const exact = tests.find(t => t.name === name)
  if (exact) return exact
  const norm = String(name ?? '').trim().toLowerCase()
  const byNorm = tests.find(t => String(t.name ?? '').trim().toLowerCase() === norm)
  if (byNorm) return byNorm
  if (file) {
    const target = String(file).replace(/\\/g, '/')
    const byFile = tests.find(t => t.file === target && t.name === name)
    if (byFile) return byFile
  }
  return null
}
