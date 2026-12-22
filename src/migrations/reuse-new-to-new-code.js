import fsExtra from 'fs-extra'
import { join } from 'path'
import { readRawJson, writeRawJson, backupFile } from './base.js'

const { readdir, pathExists } = fsExtra

async function discoveryFiles(cwd) {
  const out = []
  const tickets = await readdir(join(cwd, 'progress'), { withFileTypes: true }).catch(() => [])
  for (const entry of tickets) {
    if (!entry.isDirectory()) continue
    const rel = `progress/${entry.name}/discovery.json`
    if (await pathExists(join(cwd, rel))) out.push(rel)
  }
  return out
}

function hasNew(discovery) {
  return Array.isArray(discovery?.reuse) && discovery.reuse.some(entry => entry?.mode === 'new')
}

// Ola 6A: `reuse[].mode=new` deja de ser reuso. Se mueve a `discovery.new_code[]`
// (decisión negativa). Idempotente y con backup.
export const reuseNewToNewCode = {
  id: 'reuse-new-to-new-code',
  reversible: true,

  async detect(cwd) {
    for (const rel of await discoveryFiles(cwd)) {
      const discovery = await readRawJson(cwd, rel)
      if (hasNew(discovery)) return true
    }
    return false
  },

  async plan(cwd) {
    const files = []
    for (const rel of await discoveryFiles(cwd)) {
      const discovery = await readRawJson(cwd, rel)
      if (hasNew(discovery)) files.push(rel)
    }
    return {
      actions: [`mover reuse[].mode=new → new_code[] en ${files.length} discovery.json`],
      warnings: [],
      files,
    }
  },

  async apply(cwd) {
    let moved = 0
    const backups = []
    for (const rel of await discoveryFiles(cwd)) {
      const discovery = await readRawJson(cwd, rel)
      if (!hasNew(discovery)) continue
      backups.push(await backupFile(cwd, rel))
      const next = structuredClone(discovery)
      next.new_code = Array.isArray(next.new_code) ? next.new_code : []
      const kept = []
      for (const entry of next.reuse ?? []) {
        if (entry?.mode !== 'new') { kept.push(entry); continue }
        next.new_code.push({
          capability: entry.capability ?? entry.reason ?? 'unknown',
          searched: entry?.evidence?.search_terms ?? [],
          found: [],
          why_not_reuse: entry.reason ?? entry.capability ?? 'legacy new',
          evidence: entry?.evidence?.architecture ? [entry.evidence.architecture] : [],
        })
        moved++
      }
      next.reuse = kept
      await writeRawJson(cwd, rel, next)
    }
    return { applied: moved > 0, moved, backup: backups[0] ?? null, backups }
  },

  async verify(cwd) {
    for (const rel of await discoveryFiles(cwd)) {
      const discovery = await readRawJson(cwd, rel)
      if (hasNew(discovery)) return false
    }
    return true
  },
}
