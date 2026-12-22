import fsExtra from 'fs-extra'
import { join, normalize, sep } from 'path'

const { readFile, writeFile, remove, ensureDir, pathExists, readdir, stat } = fsExtra

// ─── Journal local de cierre post-merge (CLI-01/CLI-06) ──────────────────────
// Si el commit de bookkeeping falla después del merge, el CLI restaura el árbol
// al estado previo al comando (sin archivos staged/modificados por el intento) y
// guarda en `.harness/closure/<ticket>.json` (ignorado por git) el estado que
// necesita el rerun para completar el cierre de forma idempotente.

export function closureJournalDir(cwd = process.cwd()) {
  return join(cwd, '.harness', 'closure')
}

export function closureJournalPath(cwd = process.cwd(), featureId) {
  const safe = String(featureId ?? '').replace(/[^\w.-]+/g, '_') || 'ticket'
  return join(closureJournalDir(cwd), `${safe}.json`)
}

function canonicalClosurePaths(featureId) {
  return [
    'feature_list.json',
    'progress/history.md',
    'CHECKPOINTS.md',
  ]
}

async function listFilesRecursive(root, rel = '', out = []) {
  let entries = []
  try { entries = await readdir(join(root, rel), { withFileTypes: true }) } catch { return out }
  for (const entry of entries) {
    const next = rel ? `${rel}/${entry.name}` : entry.name
    if (entry.isDirectory()) await listFilesRecursive(root, next, out)
    else if (entry.isFile()) out.push(next.replace(/\\/g, '/'))
  }
  return out
}

export async function closureSnapshotPaths(cwd, featureId) {
  const paths = new Set(canonicalClosurePaths(featureId))
  const ticketDir = join('progress', featureId)
  for (const rel of await listFilesRecursive(cwd, ticketDir)) paths.add(rel)
  return [...paths].sort()
}

export async function captureClosureSnapshot(cwd, featureId) {
  const entries = {}
  for (const rel of await closureSnapshotPaths(cwd, featureId)) {
    const abs = join(cwd, rel)
    const exists = await pathExists(abs)
    if (!exists) {
      entries[rel] = { exists: false, content: null }
      continue
    }
    try {
      const st = await stat(abs)
      if (!st.isFile()) continue
      entries[rel] = { exists: true, content: await readFile(abs, 'utf8') }
    } catch {
      entries[rel] = { exists: false, content: null }
    }
  }
  return { ticket: featureId, entries }
}

function assertSafeRel(rel) {
  const norm = normalize(String(rel ?? '')).replace(/\\/g, '/')
  if (!norm || norm.startsWith('/') || /^[A-Za-z]:/.test(norm) || norm.split('/').includes('..')) {
    throw new Error(`closureJournal: path inválido "${rel}"`)
  }
  return norm
}

export function diffClosureStates(before = {}, after = {}) {
  const out = {}
  const keys = new Set([...Object.keys(before?.entries ?? {}), ...Object.keys(after?.entries ?? {})])
  for (const rel of keys) {
    const a = before?.entries?.[rel] ?? { exists: false, content: null }
    const b = after?.entries?.[rel] ?? { exists: false, content: null }
    if (a.exists !== b.exists || a.content !== b.content) {
      out[rel] = { exists: b.exists, content: b.content }
    }
  }
  return out
}

export async function restoreClosureSnapshot(cwd, featureId, snapshot) {
  const entries = snapshot?.entries ?? {}
  for (const [rel, entry] of Object.entries(entries)) {
    const path = assertSafeRel(rel)
    const abs = join(cwd, path)
    if (entry?.exists) {
      await ensureDir(join(abs, '..'))
      await writeFile(abs, String(entry.content ?? ''), 'utf8')
    } else {
      await remove(abs).catch(() => {})
    }
  }
  // Archivos nuevos bajo progress/<ticket>/ creados por el intento fallido.
  const ticketDir = join('progress', featureId)
  const current = await listFilesRecursive(cwd, ticketDir)
  for (const rel of current) {
    if (Object.prototype.hasOwnProperty.call(entries, rel)) continue
    await remove(join(cwd, rel)).catch(() => {})
  }
  return true
}

export async function applyClosureResume(cwd, journal) {
  const entries = journal?.resume?.entries ?? {}
  const applied = []
  for (const [rel, entry] of Object.entries(entries)) {
    const path = assertSafeRel(rel)
    const abs = join(cwd, path)
    if (entry?.exists) {
      await ensureDir(join(abs, '..'))
      await writeFile(abs, String(entry.content ?? ''), 'utf8')
    } else {
      await remove(abs).catch(() => {})
    }
    applied.push(path)
  }
  return applied
}

export async function readClosureJournal(cwd = process.cwd(), featureId) {
  const file = closureJournalPath(cwd, featureId)
  if (!await pathExists(file)) return null
  try {
    const parsed = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
    if (!parsed || parsed.ticket !== featureId) return null
    return parsed
  } catch {
    return null
  }
}

export async function writeClosureJournal(cwd = process.cwd(), featureId, journal = {}) {
  const dir = closureJournalDir(cwd)
  await ensureDir(dir)
  const file = closureJournalPath(cwd, featureId)
  await writeFile(file, JSON.stringify({ version: 1, ticket: featureId, ...journal }, null, 2) + '\n', 'utf8')
  return file
}

export async function clearClosureJournal(cwd = process.cwd(), featureId) {
  await remove(closureJournalPath(cwd, featureId)).catch(() => {})
}
