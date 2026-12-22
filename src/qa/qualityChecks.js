import { runShellCommand } from './shell.js'
import { createHash } from 'crypto'
import { join } from 'path'
import { readdir } from 'fs/promises'
import { appendExecution, latestExecutions, newGateRunId } from './executionLedger.js'

// Quality checks no son aceptación: no generan TCs. Se ejecutan una vez por
// batch y solo bloquean si el proyecto/CI lo declara (`blocking: true`).

// Clave de reutilización (M20.4): command, timeout, scope, inputs, changed,
// impl_hash y ci_config_hash.
export function qualityInputHash(check, changedFiles, { ciConfigHash = null, implHash = null } = {}) {
  return createHash('sha256').update(JSON.stringify({
    command: check?.command ?? '',
    timeout_ms: check?.timeout_ms ?? null,
    scope: check?.scope ?? 'full',
    inputs: check?.inputs ?? null,
    changed: check?.scope === 'changed' ? changedFiles ?? null : null,
    impl_hash: implHash ?? null,
    ci_config_hash: ciConfigHash ?? null,
  })).digest('hex')
}

// Clasificación por comando (M20.2). test/e2e NO es quality.
const QUALITY_RULES = [
  { name: 'lint', re: /(^|[^a-z])(lint|eslint|ruff|golangci|stylelint|flake8|pylint)([^a-z]|$)/i, scope: 'changed', phase: 'fast' },
  { name: 'typecheck', re: /(^|[^a-z])(typecheck|type-check|tsc|mypy|pyright|flow)([^a-z]|$)/i, scope: 'full', phase: 'fast' },
  { name: 'format', re: /(^|[^a-z])(format|prettier|biome|clang-format)([^a-z]|$)/i, scope: 'changed', phase: 'fast' },
  { name: 'coverage', re: /(^|[^a-z])(coverage|nyc|c8|jacoco|lcov|istanbul)([^a-z]|$)/i, scope: 'full', phase: 'final' },
  { name: 'security', re: /(^|[^a-z])(audit|security|snyk|bandit|trivy)([^a-z]|$)/i, scope: 'full', phase: 'final' },
]

export function classifyQualityCommand(command) {
  const text = String(command ?? '')
  // Un comando de test/e2e no es quality (salvo que además sea coverage).
  if (/(^|[^a-z])(test|e2e|spec|vitest|jest|playwright|pytest|mocha)([^a-z]|$)/i.test(text) &&
      !/coverage|nyc|c8|jacoco|lcov|istanbul/i.test(text)) {
    return null
  }
  for (const rule of QUALITY_RULES) {
    if (rule.re.test(text)) return { name: rule.name, scope: rule.scope, phase: rule.phase }
  }
  return null
}

// Mapea checks de CI + config a quality checks efectivos (M20.2).
// `blocking=auto`: required de CI → true; si no, advisory. CI gana en blocking.
export function mapQualityChecks({ ciChecks = [], config = {} } = {}) {
  const byName = new Map()

  for (const q of config?.qa?.quality ?? []) {
    const name = String(q?.name ?? '').trim()
    if (!name) continue
    byName.set(name, {
      name,
      command: q.command,
      blocking: q.blocking === true,
      scope: q.scope ?? 'full',
      phase: q.phase ?? 'final',
      threshold: q.threshold ?? null,
      timeout_ms: q.timeout_ms ?? null,
      inputs: q.inputs,
      source: 'config',
    })
  }

  for (const ci of ciChecks ?? []) {
    const cls = classifyQualityCommand(ci?.command)
    if (!cls) continue
    const existing = byName.get(cls.name)
    byName.set(cls.name, {
      name: cls.name,
      command: ci.command,
      blocking: ci.required === true,
      scope: cls.scope,
      phase: cls.phase,
      threshold: existing?.threshold ?? null,
      timeout_ms: existing?.timeout_ms ?? null,
      inputs: existing?.inputs,
      source: ci.source ?? 'ci',
    })
  }

  return [...byName.values()]
}

// Reutilización entre tickets (qa.quality_reuse=repo): la última entrada
// `quality:*` certificable por nombre, considerando todos los tickets.
async function latestQualityAcrossTickets(cwd) {
  const map = new Map()
  const tickets = await readdir(join(cwd, 'progress'), { withFileTypes: true }).catch(() => [])
  for (const entry of tickets) {
    if (!entry.isDirectory()) continue
    const latest = await latestExecutions(entry.name, cwd).catch(() => new Map())
    for (const [key, value] of latest) {
      if (value.kind !== 'quality') continue
      const prev = map.get(key)
      if (!prev || String(value.at) >= String(prev.at)) map.set(key, value)
    }
  }
  return map
}

export async function runQualityChecks(checks = [], cwd = process.cwd(), {
  changedFiles = null,
  env = process.env,
  onlyPhase = null,
  featureId = null,
  implHash = null,
  ciConfigHash = null,
  reuse = 'ticket',
  gateRunId = null,
} = {}) {
  const runId = gateRunId ?? (featureId ? newGateRunId('quality') : null)
  const results = []
  let blockingFailures = 0
  const latest = reuse === 'repo'
    ? await latestQualityAcrossTickets(cwd)
    : (featureId ? await latestExecutions(featureId, cwd).catch(() => new Map()) : new Map())

  for (const check of Array.isArray(checks) ? checks : []) {
    const name = String(check?.name ?? '').trim()
    const command = String(check?.command ?? '').trim()
    if (!name || !command) continue
    if (onlyPhase && check.phase && check.phase !== onlyPhase) continue
    const scope = check.scope === 'changed' ? 'changed' : 'full'
    if (scope === 'changed' && Array.isArray(changedFiles) && changedFiles.length === 0) {
      results.push({ name, command, status: 'skipped', reason: 'sin archivos cambiados', blocking: check.blocking === true })
      continue
    }
    const inputHash = qualityInputHash(check, changedFiles, { ciConfigHash, implHash })
    const previous = latest.get(`quality:${name}`)
    if (previous?.status === 'passed' && previous.certifiable === true &&
      previous.input_hash === inputHash && (!implHash || previous.impl_hash === implHash)) {
      results.push({ name, command, status: 'passed', reused: true, blocking: check.blocking === true })
      continue
    }
    const res = await runShellCommand(command, cwd, check.timeout_ms ?? null, env)
    const passed = res.code === 0
    if (!passed && check.blocking === true) blockingFailures++
    if (featureId) {
      await appendExecution(featureId, {
        kind: 'quality',
        test: `quality:${name}`,
        gate_run_id: runId,
        input_hash: inputHash,
        impl_hash: implHash,
        phase: 'gate',
        source: 'gate2',
        certifiable: passed,
        command,
        timeout_ms: check.timeout_ms ?? null,
        duration_ms: res.duration_ms ?? null,
        status: passed ? 'passed' : 'failed',
        attempt: 1,
        output_tail: String(res.output ?? '').slice(-1500),
      }, cwd).catch(() => {})
    }
    results.push({
      name,
      command,
      status: passed ? 'passed' : 'failed',
      code: res.code,
      duration_ms: res.duration_ms ?? null,
      blocking: check.blocking === true,
      output: String(res.output ?? '').slice(-1500),
    })
  }
  return { results, blockingFailures }
}

export function formatQualityChecks(result = {}) {
  const lines = []
  for (const check of result.results ?? []) {
    const mark = check.status === 'passed' ? '✓' : (check.status === 'skipped' ? '·' : '✗')
    lines.push(`  ${mark} ${check.name}: ${check.status}${check.blocking ? ' (blocking)' : ''}`)
  }
  if ((result.blockingFailures ?? 0) > 0) {
    lines.push(`  ${result.blockingFailures} quality check(s) blocking fallaron`)
  }
  return lines
}
