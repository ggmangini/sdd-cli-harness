import fsExtra from 'fs-extra'
import { join } from 'path'
import { readRawJson, writeRawJson, backupFile } from './base.js'

const { readdir, pathExists } = fsExtra

// Migración backcompat del cambio de fase QA (D7). No reescribe matrices ni
// inventa `impl.tests_run`: sólo normaliza el estado de `gates.review`
// (timestamps/errores obsoletos) en tickets existentes. Los tickets legacy con
// `gates.docs.matrix_hash` no nulo y `gates.qa` aún inexistente se dejan
// intactos; los cerrados no se reabren.
export function normalizeQaPhaseState(state) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) {
    return { state, changed: false }
  }
  const gates = state.gates ?? {}
  const docs = gates.docs ?? {}
  if (docs?.matrix_hash && !gates.qa) {
    return { state, changed: false }
  }
  const review = gates.review
  if (!review || typeof review !== 'object' || Array.isArray(review)) {
    return { state, changed: false }
  }
  const next = JSON.parse(JSON.stringify(state))
  const nextReview = next.gates.review
  let changed = false
  if (nextReview.status === 'approved') {
    if (!nextReview.approved_at) {
      nextReview.approved_at = next.gates?.tests?.approved_at ??
        next.updated_at ?? next.created_at ?? null
      changed = true
    }
    if (Object.prototype.hasOwnProperty.call(nextReview, 'failed_at')) {
      delete nextReview.failed_at
      changed = true
    }
    if (Object.prototype.hasOwnProperty.call(nextReview, 'errors')) {
      delete nextReview.errors
      changed = true
    }
  }
  return { state: changed ? next : state, changed }
}

async function stateFiles(cwd) {
  const out = []
  const tickets = await readdir(join(cwd, 'progress'), { withFileTypes: true }).catch(() => [])
  for (const entry of tickets) {
    if (!entry.isDirectory()) continue
    const rel = `progress/${entry.name}/state.json`
    if (await pathExists(join(cwd, rel))) out.push(rel)
  }
  return out
}

export const qaPhaseReorder = {
  id: 'qa-phase-reorder',
  reversible: true,

  async detect(cwd) {
    for (const rel of await stateFiles(cwd)) {
      const state = await readRawJson(cwd, rel)
      if (normalizeQaPhaseState(state).changed) return true
    }
    return false
  },

  async plan(cwd) {
    const files = []
    for (const rel of await stateFiles(cwd)) {
      const state = await readRawJson(cwd, rel)
      if (normalizeQaPhaseState(state).changed) files.push(rel)
    }
    return {
      actions: files.length > 0
        ? [`normalizar gates.review (timestamps/errores obsoletos) en ${files.length} state.json`]
        : [],
      warnings: files.length > 0
        ? ['No reabre tickets cerrados, no toca qa_matrix.json ni borra tests_run legacy de impl.json.']
        : [],
      files,
    }
  },

  async apply(cwd) {
    const backups = []
    let migrated = 0
    for (const rel of await stateFiles(cwd)) {
      const state = await readRawJson(cwd, rel)
      const result = normalizeQaPhaseState(state)
      if (!result.changed) continue
      backups.push(await backupFile(cwd, rel))
      await writeRawJson(cwd, rel, result.state)
      migrated++
    }
    return { applied: migrated > 0, migrated, backups, backup: backups[0] ?? null }
  },

  async verify(cwd) {
    for (const rel of await stateFiles(cwd)) {
      const state = await readRawJson(cwd, rel)
      if (normalizeQaPhaseState(state).changed) return false
    }
    return true
  },
}
