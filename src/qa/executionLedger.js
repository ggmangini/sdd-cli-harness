import fsExtra from 'fs-extra'
import { join } from 'path'
import { randomUUID } from 'crypto'
import { implReviewHash } from '../review/snapshot.js'
import { inferCheckType } from './coverage.js'

const { appendFile, ensureDir, readFile } = fsExtra

// Identifica una corrida de gate completa. Varias entradas del mismo gate
// comparten el id; dos corridas del mismo gate no. No certifica nada.
export function newGateRunId(label = 'gate') {
  return `${label}:${Date.now().toString(36)}:${randomUUID()}`
}

// Ledger append-only de ejecuciones. Gate 2 y los agentes lo usan para no
// repetir un test cuyo input/impl no cambió. No reemplaza la evidencia de
// JUnit/Playwright: la referencia.
export function executionLedgerPath(featureId, cwd = process.cwd()) {
  return join(cwd, 'progress', featureId, 'execution.jsonl')
}

export function executionStatePath(featureId, cwd = process.cwd()) {
  return join(cwd, 'progress', featureId, 'execution-state.json')
}

function safeNumber(value) {
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : null
}

export function normalizeExecution(entry = {}) {
  return {
    ticket: String(entry.ticket ?? ''),
    kind: ['quality', 'suite', 'acceptance'].includes(entry.kind) ? entry.kind : 'acceptance',
    test: String(entry.test ?? ''),
    check: entry.check ? String(entry.check) : null,
    gate_run_id: entry.gate_run_id ? String(entry.gate_run_id) : null,
    suite_run_id: entry.suite_run_id ? String(entry.suite_run_id) : null,
    test_count: safeNumber(entry.test_count),
    input_hash: entry.input_hash ? String(entry.input_hash) : null,
    impl_hash: entry.impl_hash ? String(entry.impl_hash) : null,
    code_hash: entry.code_hash ? String(entry.code_hash) : null,
    environment_hash: entry.environment_hash ? String(entry.environment_hash) : null,
    criteria_hash: entry.criteria_hash ? String(entry.criteria_hash) : null,
    execution_hash: entry.execution_hash ? String(entry.execution_hash) : null,
    phase: ['pre-impl', 'post-impl', 'gate', 'fail'].includes(entry.phase) ? entry.phase : 'post-impl',
    source: ['agent', 'qa', 'gate2', 'fail'].includes(entry.source) ? entry.source : 'gate2',
    certifiable: entry.certifiable === true,
    attestation: entry.attestation === true,
    expires_at: entry.expires_at ? String(entry.expires_at) : null,
    mode: entry.mode === 'isolated' ? 'isolated' : 'suite',
    command: entry.command ? String(entry.command) : null,
    timeout_ms: safeNumber(entry.timeout_ms),
    duration_ms: safeNumber(entry.duration_ms),
    status: ['passed', 'failed', 'timeout', 'not_run', 'budget_exceeded', 'check_defect', 'environment_blocked'].includes(entry.status)
      ? entry.status
      : 'not_run',
    attempt: safeNumber(entry.attempt) ?? 1,
    max_attempts: safeNumber(entry.max_attempts),
    artifacts: Array.isArray(entry.artifacts) ? entry.artifacts.map(String) : [],
    output_tail: entry.output_tail ? String(entry.output_tail).slice(-4000) : '',
    at: entry.at ?? new Date().toISOString(),
  }
}

export async function appendExecution(featureId, entry, cwd = process.cwd()) {
  // Si el caller no comparte un id de corrida, cada entrada recibe uno propio.
  // Así toda entrada nueva es distinguible sin cambiar el comportamiento.
  const gateRunId = entry.gate_run_id ?? newGateRunId(entry.source ?? entry.phase ?? 'execution')
  const normalized = normalizeExecution({ ...entry, ticket: featureId, gate_run_id: gateRunId })
  const file = executionLedgerPath(featureId, cwd)
  await ensureDir(join(cwd, 'progress', featureId))
  await appendFile(file, JSON.stringify(normalized) + '\n', 'utf8')
  return normalized
}

export async function readExecutions(featureId, cwd = process.cwd()) {
  const file = executionLedgerPath(featureId, cwd)
  try {
    const raw = await readFile(file, 'utf8')
    return raw.split('\n')
      .map(line => line.trim())
      .filter(Boolean)
      .map(line => {
        try { return normalizeExecution(JSON.parse(line)) } catch { return null }
      })
      .filter(Boolean)
  } catch {
    return []
  }
}

// Último estado por test. El ledger es append-only; el índice materializado
// evita recorrer todo el archivo en cada gate.
export async function latestExecutions(featureId, cwd = process.cwd()) {
  const entries = await readExecutions(featureId, cwd)
  const latest = new Map()
  for (const entry of entries) {
    if (!entry.test) continue
    const current = latest.get(entry.test)
    if (!current || String(entry.at) >= String(current.at)) latest.set(entry.test, entry)
  }
  return latest
}

export function hasHashableInputs(test = {}) {
  const inputs = test?.inputs
  if (Array.isArray(inputs)) return inputs.length > 0
  if (!inputs || typeof inputs !== 'object') return false
  return (Array.isArray(inputs.files) && inputs.files.length > 0) ||
    (Array.isArray(inputs.env) && inputs.env.length > 0)
}

// Un test es reutilizable si hay identidad de sus entradas. Los static pueden
// usar code_hash; live/mutates necesitan inputs hashables (files/env) porque
// el estado externo no se puede probar con el código.
export function isReuseEligible(test = {}, { codeHash = null, derivedInputs = false, environmentHash = null } = {}) {
  // Un check de una sola ejecución (install/migración) reutiliza su evidencia
  // si ya pasó; no se relanza solo porque no tenga inputs hashables.
  if (test?.run_once === true) return true
  const type = inferCheckType(test)
  const liveOrMutable = ['live-db', 'live-api', 'live-ui'].includes(type) ||
    test?.mutates === true || test?.requires_clean === true
  if (liveOrMutable) {
    // Inputs explícitos (files/env) o derivados del artifact/impl con
    // environment_hash como prueba de que el entorno no cambió (CLI-05).
    return hasHashableInputs(test) ||
      (derivedInputs === true && Boolean(environmentHash))
  }
  return hasHashableInputs(test) || Boolean(codeHash)
}

export function executionReusable(entry, {
  inputHash,
  implHash,
  codeHash,
  environmentHash = null,
  requireEnvironmentHash = false,
  allowNonCertifiable = false,
} = {}) {
  if (!entry || entry.status !== 'passed') return false
  if (entry.expires_at && Date.parse(entry.expires_at) < Date.now()) return false
  if (!allowNonCertifiable && entry.certifiable !== true) return false
  if (!['post-impl', 'gate', 'fail'].includes(entry.phase)) return false
  if (inputHash && entry.input_hash !== inputHash) return false
  if (implHash && entry.impl_hash !== implHash) return false
  if (codeHash && entry.code_hash !== codeHash) return false
  if (requireEnvironmentHash && !entry.environment_hash) return false
  if (environmentHash && entry.environment_hash && entry.environment_hash !== environmentHash) return false
  return true
}

export async function currentImplHash(featureId, cwd = process.cwd()) {
  return implReviewHash(featureId, cwd)
}
