// Evidencia de comandos de gate (build, typecheck, apply, upgrade). No son
// TCs: viven en `impl.gates[]`, separados de `impl.tests_run[]`.
//
// Una entrada es evidencia solo si tiene `run_id` y un estado terminal. Un
// gate `passed` exige evidencia no vacía; `skipped` exige motivo o evidencia.
// `failed`/`blocked`/`not_run` no son verdes y bloquean el gate/merge.

import { existsSync, statSync } from 'fs'
import { join } from 'path'

export const TERMINAL_GATE_STATUSES = ['passed', 'failed', 'skipped', 'not_run', 'blocked']
export const GREEN_GATE_STATUSES = ['passed', 'skipped']
const EVIDENCE_PATH_RE = /^[^\s]+\.(?:log|txt|json|xml|html|md)$/i

function evidenceList(value) {
  if (Array.isArray(value)) return value.map(item => String(item ?? '').trim()).filter(Boolean)
  const text = String(value ?? '').trim()
  return text ? [text] : []
}

function missingEvidenceFiles(cwd, name, evidence) {
  if (!cwd) return []
  const issues = []
  for (const item of evidence) {
    if (/^https?:\/\//i.test(item)) continue
    // Un glob no es un archivo concreto: no se puede verificar con existsSync.
    if (/[*?]/.test(item)) continue
    if (!EVIDENCE_PATH_RE.test(item)) continue
    const abs = join(cwd, item)
    if (!existsSync(abs)) {
      issues.push(`${name}: evidence no existe (${item})`)
      continue
    }
    try {
      if (statSync(abs).size === 0) issues.push(`${name}: evidence vacío (${item})`)
    } catch {
      issues.push(`${name}: evidence ilegible (${item})`)
    }
  }
  return issues
}

export function gateEvidenceIssues(gates = [], { cwd = null } = {}) {
  const issues = []
  for (const [index, gate] of (Array.isArray(gates) ? gates : []).entries()) {
    const name = String(gate?.name ?? '').trim() || `gates[${index}]`
    const status = String(gate?.status ?? '').trim()
    const evidence = evidenceList(gate?.evidence)
    const reason = String(gate?.reason ?? '').trim()

    if (!String(gate?.run_id ?? '').trim()) {
      issues.push(`${name}: sin run_id (no es evidencia)`)
    }
    issues.push(...missingEvidenceFiles(cwd, name, evidence))
    if (!TERMINAL_GATE_STATUSES.includes(status)) {
      issues.push(`${name}: estado no terminal (${status || 'missing'})`)
      continue
    }
    if (status === 'passed' && evidence.length === 0) {
      issues.push(`${name}: passed sin evidence`)
      continue
    }
    if (status === 'skipped' && evidence.length === 0 && !reason) {
      issues.push(`${name}: skipped sin reason/evidence`)
      continue
    }
    if (!GREEN_GATE_STATUSES.includes(status)) {
      issues.push(`${name}: ${status} no es verde${reason ? ` (${reason})` : ''}`)
    }
  }
  return issues
}

export function formatGateRuns(gates = []) {
  return (Array.isArray(gates) ? gates : []).map(gate => {
    const name = String(gate?.name ?? 'gate')
    const status = String(gate?.status ?? 'not_run')
    const runId = gate?.run_id ? ` · run ${gate.run_id}` : ' · sin run_id'
    const duration = Number(gate?.duration_ms) > 0 ? ` · ${gate.duration_ms} ms` : ''
    const evidence = evidenceList(gate?.evidence)
    const evidenceText = evidence.length > 0 ? ` · evidence: ${evidence.join(', ')}` : ''
    const reason = gate?.reason ? ` · ${gate.reason}` : ''
    return `- ${name}: ${status}${runId}${duration}${evidenceText}${reason}`
  })
}
