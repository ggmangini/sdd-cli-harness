// Evidencia de comandos de gate (build, typecheck, apply, upgrade). No son
// TCs: viven en `impl.gates[]`, separados de `impl.tests_run[]`.
//
// Una entrada es evidencia solo si tiene `run_id` y un estado terminal. Un
// gate `passed` exige evidencia no vacía; `skipped` exige motivo o evidencia.
// `failed`/`blocked`/`not_run` no son verdes y bloquean el gate/merge.

import { existsSync, readFileSync } from 'fs'
import { join } from 'path'

export const TERMINAL_GATE_STATUSES = ['passed', 'failed', 'skipped', 'not_run', 'blocked']
export const GREEN_GATE_STATUSES = ['passed', 'skipped']
const EVIDENCE_PATH_RE = /^[^\s]+\.(?:log|txt|json|xml|html|md)$/i

function evidenceList(value) {
  if (Array.isArray(value)) return value.map(item => String(item ?? '').trim()).filter(Boolean)
  const text = String(value ?? '').trim()
  return text ? [text] : []
}

function textEvidenceState(abs) {
  try {
    const buffer = readFileSync(abs)
    if (buffer.length === 0) return 'empty'
    if (buffer.includes(0)) return 'binary'
    let controls = 0
    for (const byte of buffer) {
      if (byte < 9 || (byte > 13 && byte < 32)) controls++
    }
    if (controls / buffer.length > 0.05) return 'binary'
    const text = buffer.toString('utf8').replace(/^\uFEFF/, '')
    if (!text.trim()) return 'empty'
    return 'text'
  } catch {
    return 'unreadable'
  }
}

function missingEvidenceFiles(cwd, name, evidence, { summary = '' } = {}) {
  if (!cwd) return []
  const issues = []
  const hasSummary = Boolean(String(summary ?? '').trim())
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
    const state = textEvidenceState(abs)
    if (state === 'empty') {
      issues.push(`${name}: evidence vacío (${item})`)
    } else if (state === 'binary' && !hasSummary) {
      issues.push(
        `${name}: evidence binario/no textual sin "summary" (${item}); ` +
        'agregá summary con el resultado/exit code verificable'
      )
    } else if (state === 'unreadable') {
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
    const summary = String(gate?.summary ?? '').trim()

    if (!String(gate?.run_id ?? '').trim()) {
      issues.push(`${name}: sin run_id (no es evidencia)`)
    }
    issues.push(...missingEvidenceFiles(cwd, name, evidence, { summary }))
    if (!TERMINAL_GATE_STATUSES.includes(status)) {
      issues.push(`${name}: estado no terminal (${status || 'missing'})`)
      continue
    }
    if (status === 'passed' && evidence.length === 0) {
      issues.push(`${name}: passed sin evidence`)
      continue
    }
    if (status === 'passed') {
      const exitCode = gate?.exit_code
      if (!Number.isInteger(exitCode) || exitCode !== 0) {
        issues.push(
          `${name}: passed exige exit_code=0 (recibido: ${exitCode === undefined ? 'missing' : JSON.stringify(exitCode)})`
        )
      }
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
