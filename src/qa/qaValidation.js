import fsExtra from 'fs-extra'
import { join, dirname } from 'path'
import { createHash } from 'crypto'
import { runMatrixChecks, testCheckEntries, cleanupCommands, probeableMatrix } from './matrixChecks.js'
import { preflightCheckResult } from './checkPreflight.js'
import { validateQaMatrix } from './artifactValidator.js'
import { buildTestFingerprints } from './checkInputHash.js'
import { appendExecution, readExecutions, currentImplHash, latestExecutions, executionReusable, isReuseEligible, newGateRunId } from './executionLedger.js'
import { codeHashForTicket } from './codeHash.js'
import { withResourceLock, matrixHasExclusive } from './resourceLock.js'

const { readFile, writeFile, ensureDir, rename, remove, pathExists } = fsExtra

export function qaValidationPath(featureId, cwd = process.cwd()) {
  return join(cwd, 'progress', featureId, 'qa_validation.json')
}

export function matrixFingerprint(qaMatrix) {
  return createHash('sha256').update(JSON.stringify(qaMatrix ?? {}), 'utf8').digest('hex')
}

async function atomicWrite(file, data) {
  await ensureDir(dirname(file))
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  await writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8')
  try {
    await rename(tmp, file)
  } catch {
    await remove(file).catch(() => {})
    await rename(tmp, file)
  }
}

export async function readQaValidation(featureId, cwd = process.cwd()) {
  const file = qaValidationPath(featureId, cwd)
  if (!await pathExists(file)) return null
  try {
    return JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
  } catch {
    return null
  }
}

function expectedContractIssues(expected) {
  if (!expected || typeof expected !== 'object' || Array.isArray(expected)) return []
  const issues = []
  for (const key of ['stdout_regex', 'stderr_regex']) {
    if (expected[key] === undefined) continue
    try {
      new RegExp(String(expected[key]))
    } catch (err) {
      issues.push(`${key} inválida: ${err.message}`)
    }
  }
  if (expected.exit_code !== undefined && !Number.isInteger(Number(expected.exit_code))) {
    issues.push(`exit_code no entero: ${expected.exit_code}`)
  }
  return issues
}

// Preflight estático (A-13): valida forma, preflight, expected y cleanup sin
// ejecutar ningún comando. Es el modo de `qa-validate --check`: cuesta lo que
// la matriz, no lo que Gate 2.
function staticCheckIssues(qaMatrix, cwd, { contractMode = 'legacy', execution = null } = {}) {
  const issues = []
  for (const error of validateQaMatrix(qaMatrix, { cwd, contractMode, execution })) {
    issues.push({ check: null, command: null, file: null, line: null, column: null, error, kind: 'check_defect' })
  }
  const tests = [...(qaMatrix?.automated_tests ?? []), ...(qaMatrix?.manual_tests ?? [])]
  for (const test of tests) {
    const name = String(test?.name ?? '').trim() || 'sin-nombre'
    for (const entry of testCheckEntries(test)) {
      for (const error of expectedContractIssues(entry.expected)) {
        issues.push({
          check: name,
          command: entry.command,
          file: null, line: null, column: null,
          error: `expected inválido: ${error}`,
          kind: 'check_defect',
        })
      }
      for (const cleanup of cleanupCommands(entry.cleanup)) {
        const preflight = preflightCheckResult(cleanup, { cwd })
        for (const issue of preflight.issues ?? []) {
          issues.push({
            check: name,
            command: cleanup,
            file: issue.file ?? null,
            line: issue.line ?? null,
            column: issue.column ?? null,
            error: `cleanup inválido: ${issue.error}`,
            kind: 'check_defect',
          })
        }
      }
    }
  }
  return issues
}

async function recordQaExecutions({
  qaMatrix, result, featureId, cwd, preImplementation,
  fingerprints = null, implHash = null, codeHash = null, gateRunId = null,
  environmentHash = null,
}) {
  const fps = fingerprints ?? await buildTestFingerprints(qaMatrix, featureId, cwd).catch(() => new Map())
  const contractHash = implHash ?? await currentImplHash(featureId, cwd).catch(() => null)
  const code = codeHash ?? await codeHashForTicket(featureId, cwd).catch(() => null)
  const byName = new Map((result.results ?? []).map(item => [item.check, item]))
  for (const test of (qaMatrix?.automated_tests ?? [])) {
    const name = String(test?.name ?? '').trim()
    if (!name) continue
    const execution = byName.get(name)
    if (!execution) continue
    if (execution.reused === true) continue
    const entries = testCheckEntries(test)
    await appendExecution(featureId, {
      kind: 'acceptance',
      test: name,
      gate_run_id: gateRunId,
      input_hash: fps.get(name) ?? null,
      impl_hash: contractHash,
      code_hash: code,
      environment_hash: environmentHash,
      phase: preImplementation ? 'pre-impl' : 'post-impl',
      source: 'qa',
      certifiable: preImplementation !== true,
      attestation: test?.run_once === true,
      expires_at: test?.attestation_expires_at ?? null,
      mode: 'suite',
      command: entries.map(entry => entry.command).join(' && ') || null,
      timeout_ms: entries[0]?.timeout_ms ?? test?.timeout_ms ?? null,
      status: execution.status ?? 'not_run',
      attempt: 1,
      output_tail: execution.error ?? execution.reason ?? '',
    }, cwd).catch(() => {})
  }
}

// Evidencia de probe: una entrada por check, no por test. `certifiable:false`
// y `phase:pre-impl` impiden que Gate 2 la reutilice como aceptación.
async function recordProbeExecutions({ featureId, result, gateRunId, cwd, environmentHash = null }) {
  for (const test of result.results ?? []) {
    for (const check of test.checks ?? []) {
      if (!check?.command) continue
      await appendExecution(featureId, {
        kind: 'acceptance',
        test: test.check,
        check: check.command,
        gate_run_id: gateRunId,
        environment_hash: environmentHash,
        phase: 'pre-impl',
        source: 'qa',
        certifiable: false,
        status: check.status ?? 'not_run',
        command: check.command,
        output_tail: check.error ?? check.reason ?? '',
        attempt: 1,
      }, cwd).catch(() => {})
    }
  }
}

// Comandos que fallaron en un probe read-only. Gate 2 los trata como
// instrumento, no como producto, sin leer un archivo nuevo. Un `not_run` de
// precondición no es un fallo de instrumento por sí solo: queda fuera.
export async function probeSuspectCommands(featureId, cwd = process.cwd()) {
  const entries = await readExecutions(featureId, cwd).catch(() => [])
  const commands = new Set()
  for (const entry of entries) {
    if (entry.phase !== 'pre-impl' || entry.certifiable === true) continue
    if (!['failed', 'check_defect'].includes(entry.status)) continue
    if (entry.command) commands.add(entry.command)
  }
  return [...commands]
}

// Mensaje de Gate 2 sobre probes pre-impl: no debe prometer un check_defect
// que el resultado actual desmiente. Puro y testeable.
export function probeSuspectNotice({ commands = [], artifact = null } = {}) {
  const count = Array.isArray(commands) ? commands.length : 0
  if (count === 0) return null
  if (!artifact) {
    return {
      tone: 'info',
      text: `${count} check(s) con fallo histórico en probes pre-impl; no hay qa_validation actual para este gate.`,
    }
  }
  const defects = Number(artifact.check_defects ?? 0)
  const pending = Number(artifact.product_pending ?? 0)
  if (defects > 0 || pending > 0) {
    return {
      tone: 'warn',
      text:
        `${count} check(s) con fallo en probes pre-impl; si fallan en este gate se clasifican según el resultado ` +
        `actual (instrumento vs producto). Resultado actual: ${defects} check_defect(s), ${pending} product_pending.`,
    }
  }
  return {
    tone: 'info',
    text:
      `${count} check(s) con fallo histórico en probes pre-impl; la validación actual no reporta defectos ` +
      '(check_defects=0, product_pending=0).',
  }
}

// Cantidad de checks con evidencia de probe. Gate 1 la usa para avisar que
// el instrumento no se validó antes de implementar.
export async function probeEvidenceCount(featureId, cwd = process.cwd()) {
  const entries = await readExecutions(featureId, cwd).catch(() => [])
  return entries.filter(entry => entry.phase === 'pre-impl' && entry.certifiable !== true).length
}

export async function probeEvidenceCommands(featureId, cwd = process.cwd()) {
  const entries = await readExecutions(featureId, cwd).catch(() => [])
  const commands = new Set()
  for (const entry of entries) {
    if (entry.phase !== 'pre-impl' || entry.certifiable === true) continue
    if (entry.command) commands.add(entry.command)
  }
  return commands
}

// Etapa QA: por defecto ejecuta TODOS los checks una vez para validar el
// contrato, no para exigir que el producto ya esté implementado. Distingue:
//   - check_defects: preflight/expected/cleanup inválidos (bloquean)
//   - product_pending: exit normal ≠ 0 (no bloquea la etapa; Gate 2 lo tratará)
//   - not_run: precondición no cumplida
// `execute:false` es el preflight estático: no lanza procesos ni escribe.
export async function validateQaChecks(qaMatrix, cwd = process.cwd(), {
  featureId = 'ticket',
  write = true,
  execute = true,
  preImplementation = false,
  onlyNames = null,
  changedFiles = null,
  full = true,
  reuse = true,
  force = false,
  contractMode = 'legacy',
  gateRunId = null,
  execution = null,
  recordHistory = false,
  probe = false,
  shell = null,
  environmentHash = null,
} = {}) {
  let probeSkipped = 0
  let probeableCount = 0
  if (probe) {
    const plan = probeableMatrix(qaMatrix)
    qaMatrix = plan.matrix
    probeSkipped = plan.skipped
    probeableCount = plan.probeable
    // Un probe nunca certifica producto: todo fallo es instrumento/entorno y
    // no se escribe qa_validation.json. La evidencia va al ledger existente
    // (execution.jsonl) como pre-impl no certificable.
    preImplementation = true
    write = false
    recordHistory = false
    reuse = false
  }
  const runId = gateRunId ?? newGateRunId('qa')
  const allChecks = [...(qaMatrix?.automated_tests ?? []), ...(qaMatrix?.manual_tests ?? [])]
    .flatMap(test => testCheckEntries(test))
  if (allChecks.length === 0) {
    return {
      ranAny: false, static: !execute, mode: probe ? 'probe' : (execute ? 'run' : 'static'),
      check_count: 0, checkDefects: 0, productPending: 0, notRun: 0,
      instrument_suspect: 0, pre_implementation: preImplementation,
      probe, probe_skipped: probeSkipped, probeable: probeableCount,
      results: [], issues: [], written: false,
    }
  }

  if (!execute) {
    const issues = staticCheckIssues(qaMatrix, cwd, { contractMode, execution })
    return {
      ranAny: true,
      static: true,
      mode: 'static',
      check_count: allChecks.length,
      check_defects: issues.length,
      product_pending: 0,
      not_run: 0,
      instrument_suspect: 0,
      pre_implementation: preImplementation,
      probe, probe_skipped: probeSkipped, probeable: probeableCount,
      results: [],
      issues,
      written: false,
    }
  }

  const fingerprints = await buildTestFingerprints(qaMatrix, featureId, cwd).catch(() => new Map())
  const implHash = await currentImplHash(featureId, cwd).catch(() => null)
  const codeHash = await codeHashForTicket(featureId, cwd).catch(() => null)
  const skipNames = []
  if (reuse && !force && !preImplementation) {
    const latest = await latestExecutions(featureId, cwd).catch(() => new Map())
    for (const test of (qaMatrix?.automated_tests ?? [])) {
      const name = String(test?.name ?? '').trim()
      if (!name) continue
      const runOnce = test?.run_once === true
      const inputHash = fingerprints.get(name)
      if (!inputHash && !runOnce) continue
      const live = ['live-db', 'live-api', 'live-ui'].includes(test?.type) ||
        test?.mutates === true || test?.requires_clean === true
      if (!isReuseEligible(test, { codeHash, derivedInputs: Boolean(inputHash), environmentHash })) continue
      const entry = latest.get(name)
      if (runOnce) {
        const requireEnvironmentHash = !test?.attestation_expires_at
        if (executionReusable(entry, { environmentHash, requireEnvironmentHash })) skipNames.push(name)
        continue
      }
      if (executionReusable(entry, {
        inputHash, codeHash, environmentHash,
        requireEnvironmentHash: live,
      })) skipNames.push(name)
    }
  }
  if (skipNames.length > 0) {
    console.log(`  ↺ qa-validate: ${skipNames.length} check(s) reutilizados (input/code sin cambios)`)
  }
  const run = () => runMatrixChecks(qaMatrix, cwd, {
    full: onlyNames && onlyNames.length > 0 ? false : full,
    onlyNames,
    changedFiles,
    ledgerSkips: skipNames,
    execution,
    gateRunId: runId,
    recordHistory,
    shell,
    // La etapa QA no tiene suite: los checks `test_result` se resuelven en
    // Gate 2, no se marcan como defecto.
    deferSuiteChecks: true,
    // CLI-9: fast-fail de errores de instrumento repetidos (default true).
    failFastInstrument: execution?.fail_fast_instrument !== false,
  })
  const result = matrixHasExclusive(qaMatrix)
    ? await withResourceLock(`matrix-${featureId}`, run, { cwd })
    : await run()
  if (probe) {
    await recordProbeExecutions({ featureId, result, gateRunId: runId, cwd, environmentHash })
  }
  if (write) {
    await recordQaExecutions({
      qaMatrix, result, featureId, cwd, preImplementation,
      fingerprints, implHash, codeHash, gateRunId: runId, environmentHash,
    }).catch(() => {})
  }
  const checkDefects = result.checkDefects ?? 0
  const productFailures = Math.max(0, (result.failed ?? 0) - checkDefects)
  let issues = result.issues ?? []
  // Antes de implementar, el producto no existe: un exit ≠ 0 no puede
  // atribuirse al producto. Se marca como instrumento/entorno sospechoso para
  // que QA corrija el check en vez de mandar al implementador a "arreglar".
  const instrumentSuspect = preImplementation ? productFailures : 0
  const productPending = preImplementation ? 0 : productFailures
  if (preImplementation && instrumentSuspect > 0) {
    issues = issues.map(issue => issue.kind === 'test_failed'
      ? { ...issue, kind: 'instrument_suspect' }
      : issue)
    if (!issues.some(issue => issue.kind === 'instrument_suspect')) {
      issues.push({
        check: null,
        command: null,
        file: null, line: null, column: null,
        error: `${instrumentSuspect} check(s) fallaron antes de implementar; no se puede atribuir al producto`,
        kind: 'instrument_suspect',
      })
    }
  }
  const artifact = {
    feature: featureId,
    mode: probe ? 'probe' : 'run',
    read_only_only: probe,
    probe_skipped: probeSkipped,
    probeable: probeableCount,
    gate_run_id: runId,
    matrix_hash: matrixFingerprint(qaMatrix),
    checked_at: new Date().toISOString(),
    pre_implementation: preImplementation,
    check_defects: checkDefects,
    instrument_suspect: instrumentSuspect,
    product_pending: productPending,
    not_run: result.notRunCount ?? 0,
    deferred: result.deferred ?? [],
    deferred_count: result.deferredCount ?? 0,
    budget_exceeded: result.budget_exceeded === true,
    budget: result.budget ?? null,
    plan: result.plan ?? null,
    // Evidencia de la etapa QA para el mismo gate: Gate 2 la consume sin
    // volver a ejecutar. Un test diferido (`test_result` sin suite) no es
    // evidencia: Gate 2 lo ejecuta cuando la suite ya corrió.
    check_evidence: Object.fromEntries((result.results ?? [])
      .filter(item => item.deferred !== true)
      .map(item => [item.check, {
        check: item.check,
        status: item.status,
        reason: item.reason ?? null,
        error: item.error ?? null,
        checks: item.checks ?? [],
      }])),
    issues,
    results: result.results ?? [],
  }
  if (!probe && write) await atomicWrite(qaValidationPath(featureId, cwd), artifact)
  return {
    ...artifact,
    probe,
    ranAny: result.ranAny !== false,
    static: false,
    check_count: allChecks.length,
    raw: result,
    written: probe ? false : write,
  }
}

// Comandos que ya fallaron en una validación pre-implementación. Gate 2 los
// trata como defecto de instrumento, no como fallo de producto.
export function instrumentSuspectCommands(artifact) {
  if (!artifact?.pre_implementation) return []
  const commands = new Set()
  for (const issue of artifact.issues ?? []) {
    if (issue.kind === 'instrument_suspect' && issue.command) commands.add(issue.command)
  }
  for (const result of artifact.results ?? []) {
    for (const check of result.checks ?? []) {
      if (check.status === 'failed' && check.command) commands.add(check.command)
    }
  }
  return [...commands]
}

export async function qaValidationIsCurrent(featureId, qaMatrix, cwd = process.cwd()) {
  const artifact = await readQaValidation(featureId, cwd)
  if (!artifact) return false
  if ((artifact.check_defects ?? 0) > 0) return false
  return artifact.matrix_hash === matrixFingerprint(qaMatrix)
}
