import fsExtra from 'fs-extra'
import { join, dirname } from 'path'
import {
  ensureTicketState,
  readTicketState,
  updateTicketState,
  legacyMergeToGate,
  readLegacyMergeState,
} from './ticketState.js'

const { writeFile, ensureDir } = fsExtra

// Estado persistido del cierre de Gate 3. `merge_state.json` se conserva por
// compatibilidad con proyectos existentes, pero la fuente autoritativa es
// `progress/<ticket>/state.json → gates.merge`. Cada escritura actualiza ambos.
export function mergeStatePath(featureId, cwd = process.cwd()) {
  return join(cwd, 'progress', featureId, 'merge_state.json')
}

function gateToLegacy(featureId, gate, updatedAt = null) {
  return {
    feature: featureId,
    merged: gate?.merged === true,
    pr: gate?.pr ?? null,
    tag: gate?.tag ?? null,
    release: gate?.release ?? null,
    release_skipped: gate?.release_skipped === true,
    base_branch: gate?.base_branch ?? null,
    jira_done: gate?.jira_done === true,
    bookkeeping: gate?.bookkeeping === true,
    done: gate?.done === true || gate?.phase === 'done',
    closure_pending: gate?.closure_pending === true,
    manual_done: gate?.manual_done === true,
    manual_done_mode: gate?.manual_done_mode ?? null,
    manual_done_at: gate?.manual_done_at ?? null,
    confirm_merge: gate?.confirm_merge === true,
    confirm_merge_at: gate?.confirm_merge_at ?? null,
    phase: gate?.phase ?? 'pending',
    updated_at: updatedAt ?? gate?.updated_at ?? new Date().toISOString(),
  }
}

export async function readMergeState(featureId, cwd = process.cwd()) {
  const [legacy, state] = await Promise.all([
    readLegacyMergeState(featureId, cwd),
    readTicketState(featureId, cwd),
  ])
  const gate = state?.gates?.merge
  if (gate) {
    const stateTime = Date.parse(state.updated_at ?? '') || 0
    const legacyTime = Date.parse(legacy?.updated_at ?? '') || 0
    if (!legacy || stateTime >= legacyTime) {
      return gateToLegacy(featureId, gate, state.updated_at)
    }
  }
  if (legacy) return legacy
  return null
}

function derivePhase(gate = {}) {
  if (gate.reopened === true) return 'reopened'
  if (gate.done === true && gate.jira_done !== false) return 'done'
  if (gate.bookkeeping === true && gate.jira_done === true) return 'bookkeeping'
  if (gate.jira_done === true) return 'jira_done'
  if (gate.tag || gate.release_skipped === true) return 'tagged'
  if (gate.merged === true) return 'merged'
  return 'pending'
}

export async function writeMergeState(featureId, patch = {}, cwd = process.cwd()) {
  const previousLegacy = await readLegacyMergeState(featureId, cwd)
  const previousState = await readTicketState(featureId, cwd)
  const previousGate = previousState?.gates?.merge ?? null
  // Canonico primero; el legacy solo rellena lo que falte. Un legacy viejo
  // (sin merged/pr) no puede borrar el registro canonico (A-31).
  const baseGate = {
    ...(previousLegacy ? legacyMergeToGate(previousLegacy) : {}),
    ...(previousGate ?? {}),
  }
  const updatedAt = new Date().toISOString()
  const nextGate = {
    ...baseGate,
    ...patch,
    updated_at: updatedAt,
  }
  nextGate.phase = patch.phase ?? derivePhase(nextGate)
  nextGate.done = nextGate.done === true
  const nextLegacy = {
    ...gateToLegacy(featureId, nextGate, updatedAt),
    ...patch,
    feature: featureId,
    updated_at: updatedAt,
  }

  const file = mergeStatePath(featureId, cwd)
  await ensureDir(dirname(file))
  await writeFile(file, JSON.stringify(nextLegacy, null, 2) + '\n', 'utf8')
  await ensureTicketState(featureId, { cwd })
  await updateTicketState(featureId, { gates: { merge: nextGate } }, cwd)
  return nextLegacy
}
