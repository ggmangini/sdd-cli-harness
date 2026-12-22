import fsExtra from 'fs-extra'
import { join } from 'path'
import { isCacheValid } from './contextCache.js'

const { ensureDir, pathExists, readFile, writeFile, readdir, remove } = fsExtra

export const INDEX_STATE_FILE = '.harness/graphify-index.json'

// Estado de índice Graphify. En WP0 solo se usa para marcar `needs_reindex` en
// retrofit (M17.3); WP3 lo extiende con generaciones/staging.
export async function readGraphifyState(cwd = process.cwd()) {
  const file = join(cwd, INDEX_STATE_FILE)
  if (!await pathExists(file)) return null
  try {
    return JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
  } catch {
    return null
  }
}

export async function markNeedsReindex(cwd = process.cwd(), reasons = []) {
  const state = await readGraphifyState(cwd) ?? {}
  state.needs_reindex = true
  state.reindex_reasons = [...new Set([...(state.reindex_reasons ?? []), ...reasons])]
  await ensureDir(join(cwd, '.harness'))
  await writeFile(join(cwd, INDEX_STATE_FILE), JSON.stringify(state, null, 2) + '\n', 'utf8')
  return state
}

// Escritura atómica simple del estado de índice (WP3).
export async function writeGraphifyState(cwd = process.cwd(), state = {}) {
  await ensureDir(join(cwd, '.harness'))
  await writeFile(join(cwd, INDEX_STATE_FILE), JSON.stringify(state, null, 2) + '\n', 'utf8')
  return state
}

// Caches de contexto por ticket que no pasan la validación de versión (F3).
export async function staleCacheTickets(cwd = process.cwd()) {
  const state = await readGraphifyState(cwd)
  const out = []
  const tickets = await readdir(join(cwd, 'progress'), { withFileTypes: true }).catch(() => [])
  for (const entry of tickets) {
    if (!entry.isDirectory()) continue
    const file = join(cwd, 'progress', entry.name, 'graphify_context.status.json')
    try {
      const status = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
      if (!isCacheValid({ status, activeState: state })) out.push(entry.name)
    } catch { /* sin cache o ilegible */ }
  }
  return out
}

// Invalida (borra) los caches de contexto de los tickets indicados. No reindexa.
export async function invalidateGraphifyCaches(cwd, tickets = []) {
  let removed = 0
  for (const ticket of tickets) {
    for (const name of ['graphify_context.md', 'graphify_context.status.json']) {
      const file = join(cwd, 'progress', ticket, name)
      if (await pathExists(file)) {
        await remove(file).catch(() => {})
        removed++
      }
    }
  }
  return { removed }
}
