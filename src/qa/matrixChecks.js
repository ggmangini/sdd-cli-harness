import { existsSync } from 'fs'
import { spawnSync } from 'child_process'
import { join } from 'path'
import { runShellCommand } from './shell.js'
import { planCheckExecution, buildExecutionPlan, executionPlanOptions } from './executionPlan.js'
import { suiteResultsMap } from './testResults.js'
import { preflightCheckResult } from './checkPreflight.js'
import { selectMatrixTests, normalizeImpactPath } from './impact.js'
import { classifyFailure } from '../runtime/classify.js'
import { inferCheckType } from './checkType.js'
import { appendTimeoutSamples } from './timeouts.js'
import { callMcpTool } from '../mcp/broker.js'
import { isEffectivelyReadOnly } from './checkEffects.js'
import { instrumentFailureSignature } from './instrumentFailure.js'
import { stableStringify } from '../config/normalize.js'
import {
  resolveExecutionBudget,
  createBudgetTracker,
  groupIntoBlocks,
  runPool,
  resolveCheckTimeout,
  estimateCheckDurationMs,
  estimateCommandDuration,
  readDurationHistory,
} from './budget.js'

// ─── Checks ejecutables por test de la QA matrix ─────────────────────────────
// Cada item de automated_tests / manual_tests puede traer:
//   - `check: string`  (compatibilidad)
//   - `checks: [string | { name, command }]` (varios asserts dentro del mismo TC)
// Un test con varios checks sigue siendo UN test/TC; pasa solo si todos sus
// comandos salen 0. Esto permite consolidar por artefacto sin perder asserts.
// Vacío = sin verificación máquina (solo texto). Sin checks, ranAny = false.
//
// Separación de deberes: QA define el check, el programador lo hace pasar,
// el CLI lo ejecuta — el exit code decide, no el JSON que él escribe.

// Exit code reservado para “no ejecutado por precondición”. No es un fallo
// del producto: el gate debe mostrarlo como not_run y pedir decisión humana.
export const NOT_RUN_EXIT_CODE = 78
// Exit code reservado para “defecto de instrumento/check”: el script detectó
// que su propio fixture/SQL/herramienta está mal. No se atribuye al producto.
export const CHECK_DEFECT_EXIT_CODE = 79

export function preconditionOf(test = {}) {
  const raw = test?.precondition
  if (typeof raw === 'string' && raw.trim()) return { command: raw.trim(), reason: '' }
  if (raw && typeof raw === 'object' && String(raw.command ?? '').trim()) {
    return { command: String(raw.command).trim(), reason: String(raw.reason ?? '').trim() }
  }
  return null
}

export function notRunReason(output) {
  const text = String(output ?? '').trim()
  if (!text) return ''
  try {
    const json = JSON.parse(text)
    if (json && (json.harness === 'not_run' || json.status === 'not_run')) {
      return String(json.reason ?? json.message ?? '').trim()
    }
  } catch { /* salida no JSON */ }
  return ''
}

export function checkDefectReason(output) {
  const text = String(output ?? '').trim()
  if (!text) return ''
  try {
    const json = JSON.parse(text)
    if (json && (json.harness === 'check_defect' || json.status === 'check_defect')) {
      return String(json.error ?? json.reason ?? json.message ?? '').trim() || 'check defect declarado por el instrumento'
    }
  } catch { /* salida no JSON */ }
  return ''
}

const CHECK_KIND_RANK = { setup: 0, action: 1, verify: 2 }

function sortCheckEntries(entries = []) {
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => {
      const rankA = CHECK_KIND_RANK[a.entry.kind] ?? CHECK_KIND_RANK.action
      const rankB = CHECK_KIND_RANK[b.entry.kind] ?? CHECK_KIND_RANK.action
      return rankA - rankB || a.index - b.index
    })
    .map(item => item.entry)
}

export function mcpCheckLabel(mcp = {}) {
  return `mcp:${String(mcp?.server ?? '').trim()}/${String(mcp?.tool ?? '').trim()}`
}

export function mcpCleanupSpecs(value) {
  if (!value) return []
  const list = Array.isArray(value) ? value : [value]
  return list
    .filter(item => item && typeof item === 'object' && String(item.server ?? '').trim() && String(item.tool ?? '').trim())
    .map(item => ({
      server: String(item.server).trim(),
      tool: String(item.tool).trim(),
      args: item.args && typeof item.args === 'object' && !Array.isArray(item.args) ? item.args : {},
    }))
}

function mcpCallResultData(res = {}) {
  const result = res?.result ?? {}
  const content = Array.isArray(result.content) ? result.content : []
  const text = content
    .map(item => item?.type === 'text' ? String(item.text ?? '') : JSON.stringify(item))
    .join('\n')
  let data = result.structuredContent
  if (data === undefined) {
    if (content.length === 1 && content[0]?.type === 'text') {
      try { data = JSON.parse(String(content[0].text ?? '')) } catch { data = String(content[0].text ?? '') }
    } else if (content.length > 0) {
      data = text
    } else {
      data = result ?? null
    }
  }
  return { data: data ?? null, text: text || (typeof data === 'string' ? data : JSON.stringify(data ?? null)) }
}

function mcpPathValue(data, path) {
  const parts = String(path ?? '').replace(/\[(\d+)\]/g, '.$1').split('.').map(p => p.trim()).filter(Boolean)
  let cur = data
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined
    cur = cur[part]
  }
  return cur
}

function deepContains(actual, expected) {
  if (expected === null || typeof expected !== 'object') return Object.is(actual, expected)
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return false
    return expected.every(item => actual.some(value => deepContains(value, item)))
  }
  if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return false
  return Object.entries(expected).every(([k, v]) =>
    Object.prototype.hasOwnProperty.call(actual, k) && deepContains(actual[k], v)
  )
}

const MCP_EXPECT_KEYS = new Set([
  'is_error', 'text_contains', 'text_regex', 'json_path',
  'equals', 'not_equals', 'exists', 'matches', 'contains',
])

export function evaluateMcpExpected(expected, { isError = false, data = null, text = '' } = {}) {
  const mismatches = []
  if (expected === undefined || expected === null) {
    if (isError) mismatches.push('tool devolvió isError=true')
    return { ok: mismatches.length === 0, mismatches }
  }
  if (typeof expected === 'string') {
    if (isError) mismatches.push('tool devolvió isError=true')
    if (!String(text ?? '').includes(expected)) mismatches.push(`texto no contiene "${expected}"`)
    return { ok: mismatches.length === 0, mismatches }
  }
  if (typeof expected !== 'object' || Array.isArray(expected)) {
    const isAssertionObject = false
    void isAssertionObject
    if (isError) mismatches.push('tool devolvió isError=true')
    if (!deepContains(data, expected)) mismatches.push('resultado no contiene el valor esperado')
    return { ok: mismatches.length === 0, mismatches }
  }
  const hasAssertionKeys = Object.keys(expected).some(k => MCP_EXPECT_KEYS.has(k))
  if (!hasAssertionKeys) {
    if (isError) mismatches.push('tool devolvió isError=true')
    if (!deepContains(data, expected)) mismatches.push('resultado no contiene el subconjunto esperado')
    return { ok: mismatches.length === 0, mismatches }
  }
  if (expected.is_error !== undefined) {
    if (Boolean(expected.is_error) !== Boolean(isError)) {
      mismatches.push(`is_error esperado ${expected.is_error}, obtenido ${isError}`)
    }
  } else if (isError) {
    mismatches.push('tool devolvió isError=true')
  }
  let target = data
  if (expected.json_path !== undefined) {
    target = mcpPathValue(data, expected.json_path)
  }
  if (expected.exists !== undefined) {
    const present = target !== undefined && target !== null
    if (Boolean(expected.exists) !== present) mismatches.push(`exists esperado ${expected.exists} en ${expected.json_path ?? 'result'}`)
  }
  if (Object.prototype.hasOwnProperty.call(expected, 'equals')) {
    if (stableStringify(target) !== stableStringify(expected.equals)) {
      mismatches.push(`valor distinto al esperado en ${expected.json_path ?? 'result'}`)
    }
  }
  if (Object.prototype.hasOwnProperty.call(expected, 'not_equals')) {
    if (stableStringify(target) === stableStringify(expected.not_equals)) {
      mismatches.push(`valor no debe ser igual a ${JSON.stringify(expected.not_equals)}`)
    }
  }
  if (Object.prototype.hasOwnProperty.call(expected, 'contains')) {
    if (!deepContains(target, expected.contains)) {
      mismatches.push(`valor no contiene lo esperado en ${expected.json_path ?? 'result'}`)
    }
  }
  if (expected.matches !== undefined) {
    try {
      if (!new RegExp(String(expected.matches)).test(String(target ?? ''))) {
        mismatches.push(`valor no cumple /${expected.matches}/`)
      }
    } catch (err) { mismatches.push(`matches regex inválida: ${err.message}`) }
  }
  if (expected.text_contains && !String(text ?? '').includes(expected.text_contains)) {
    mismatches.push(`texto no contiene "${expected.text_contains}"`)
  }
  if (expected.text_regex) {
    try {
      if (!new RegExp(String(expected.text_regex)).test(String(text ?? ''))) {
        mismatches.push(`texto no cumple /${expected.text_regex}/`)
      }
    } catch (err) { mismatches.push(`text_regex inválida: ${err.message}`) }
  }
  return { ok: mismatches.length === 0, mismatches }
}

export function testCheckEntries(test = {}) {
  const raw = Array.isArray(test?.checks) ? test.checks : []
  const entries = raw
    .map(entry => {
      if (typeof entry === 'string') {
        return {
          command: entry.trim(),
          kind: null,
          expected: typeof test?.expected === 'object' ? test.expected : undefined,
          // El cleanup de nivel test corre una sola vez al final del test en
          // runOne; no se hereda al entry.
          cleanup: undefined,
          cleanup_mcp: undefined,
          exclusive: test?.exclusive === true,
          mutates: test?.mutates === true,
          requiresClean: test?.requires_clean === true,
          readOnly: test?.read_only,
          timeout_ms: test?.timeout_ms ?? null,
        }
      }
      const verify = entry?.kind === 'verify'
      const rawMcp = entry?.mcp && typeof entry.mcp === 'object' && !Array.isArray(entry.mcp)
        ? entry.mcp
        : null
      const mcp = rawMcp
        ? {
            server: String(rawMcp.server ?? '').trim(),
            tool: String(rawMcp.tool ?? '').trim(),
            args: rawMcp.args && typeof rawMcp.args === 'object' && !Array.isArray(rawMcp.args) ? rawMcp.args : {},
            mode: rawMcp.mode === 'write'
              ? 'write'
              : rawMcp.mode === 'read'
                ? 'read'
                : (verify ? 'read' : (entry?.mutates === true || test?.mutates === true ? 'write' : 'read')),
          }
        : null
      const cleanupMcp = entry?.cleanup_mcp
      return {
        command: String(entry?.command ?? entry?.check ?? '').trim() || (mcp ? mcpCheckLabel(mcp) : ''),
        name: entry?.name,
        kind: entry?.kind ?? null,
        mcp,
        expected: entry?.expected ?? (typeof test?.expected === 'object' ? test.expected : undefined),
        // El cleanup de nivel test pertenece al test y runOne lo ejecuta una
        // sola vez al final. El entry solo ejecuta su propio cleanup; el
        // verify es read-only y no hereda efectos del test.
        cleanup: entry?.cleanup,
        cleanup_mcp: cleanupMcp,
        exclusive: entry?.exclusive === true || test?.exclusive === true,
        mutates: entry?.mutates === true || (!verify && test?.mutates === true) ||
          (mcp?.mode === 'write') || mcpCleanupSpecs(cleanupMcp).length > 0,
        requiresClean: entry?.requires_clean === true || (!verify && test?.requires_clean === true),
        readOnly: mcp?.mode === 'write'
          ? false
          : (entry?.read_only ?? (verify ? true : test?.read_only)),
        type: entry?.type,
        test_result: entry?.test_result ?? entry?.testResult ?? null,
        timeout_ms: entry?.timeout_ms ?? test?.timeout_ms ?? null,
      }
    })
    .filter(entry => entry.command || entry.test_result || entry.type === 'test_result')
  if (entries.length > 0) return sortCheckEntries(entries)

  // Matriz anterior a `checks`: un único `check`.
  const single = String(test?.check ?? '').trim()
  if (!single) return []
  return sortCheckEntries([{
    command: single,
    kind: null,
    expected: typeof test?.expected === 'object' ? test.expected : undefined,
    cleanup: undefined,
    exclusive: test?.exclusive === true,
    mutates: test?.mutates === true,
    requiresClean: test?.requires_clean === true,
    readOnly: test?.read_only,
    timeout_ms: test?.timeout_ms ?? null,
  }])
}

// Un check es probeable si no muta estado y no exige limpieza. `read_only`
// puede declararse explícitamente; si no, se deriva del contrato de efectos.
// Un `read_only: true` con mutates/requires_clean/action/setup es contradictorio:
// no se probea (el gate lo tratará como check defectuoso).
export function isCheckReadOnly(test = {}, entry = {}) {
  return isEffectivelyReadOnly(test, entry)
}

// Devuelve una copia de la matriz con solo los tests cuyos checks son todos
// read-only. Un test con un solo check mutante se omite completo: probar solo
// la parte read-only cambiaría el significado del test.
export function probeableMatrix(qaMatrix = {}) {
  const keep = (tests = []) => {
    const out = []
    let skipped = 0
    for (const test of tests) {
      const entries = testCheckEntries(test)
      if (entries.length === 0) continue
      if (entries.every(entry => isCheckReadOnly(test, entry))) out.push(test)
      else skipped++
    }
    return { out, skipped }
  }
  const automated = keep(qaMatrix?.automated_tests ?? [])
  const manual = keep(qaMatrix?.manual_tests ?? [])
  return {
    matrix: {
      ...qaMatrix,
      automated_tests: automated.out,
      manual_tests: manual.out,
    },
    skipped: automated.skipped + manual.skipped,
    probeable: automated.out.length + manual.out.length,
  }
}

export function testCheckCommands(test = {}) {
  return testCheckEntries(test).map(entry => entry.command)
}

export function cleanupCommands(value) {
  if (typeof value === 'string') return value.trim() ? [value.trim()] : []
  if (Array.isArray(value)) return value.map(v => String(v ?? '').trim()).filter(Boolean)
  return []
}

// Contrato `expected`: si el comando sale 0 pero la salida no coincide, es un
// defecto del check. Un exit distinto de 0 con expected.exit_code=0 sigue
// siendo un fallo del producto (el código no está listo).
export function evaluateExpected(expected, result = {}) {
  if (!expected) return { ok: true, mismatches: [] }
  const exp = typeof expected === 'string' ? { stdout_contains: expected } : expected
  const output = String(result.output ?? '')
  const mismatches = []
  if (exp.exit_code !== undefined && Number(exp.exit_code) !== Number(result.code)) {
    mismatches.push(`exit_code esperado ${exp.exit_code}, obtenido ${result.code}`)
  }
  if (exp.stdout_contains && !output.includes(exp.stdout_contains)) {
    mismatches.push(`stdout no contiene "${exp.stdout_contains}"`)
  }
  if (exp.stdout_regex) {
    try {
      if (!new RegExp(exp.stdout_regex).test(output)) mismatches.push(`stdout no cumple /${exp.stdout_regex}/`)
    } catch {
      mismatches.push(`stdout_regex inválida: ${exp.stdout_regex}`)
    }
  }
  if (exp.stderr_contains && !output.includes(exp.stderr_contains)) {
    mismatches.push(`stderr no contiene "${exp.stderr_contains}"`)
  }
  if (exp.stderr_regex) {
    try {
      if (!new RegExp(exp.stderr_regex).test(output)) mismatches.push(`stderr no cumple /${exp.stderr_regex}/`)
    } catch {
      mismatches.push(`stderr_regex inválida: ${exp.stderr_regex}`)
    }
  }
  return { ok: mismatches.length === 0, mismatches }
}

export function hasMatrixCheck(test = {}) {
  return testCheckEntries(test).length > 0
}

// Estimación de costo para checkpoints humanos. Solo usa p95 histórico real:
// un check sin historial se cuenta como desconocido, no se inventa un número.
export function estimateMatrixCost(qaMatrix = {}, { history = {}, execution = null } = {}) {
  const budget = resolveExecutionBudget(execution ?? {})
  const tests = [...(qaMatrix?.automated_tests ?? []), ...(qaMatrix?.manual_tests ?? [])]
  const byType = {}
  let checks = 0
  let knownMs = 0
  let unknown = 0
  let live = 0
  let mutating = 0
  for (const test of tests) {
    const declaredType = inferCheckType(test)
    const isMutating = test?.mutates === true || test?.requires_clean === true
    for (const entry of testCheckEntries(test)) {
      checks++
      const type = isMutating ? 'mutating' : declaredType
      if (type.startsWith('live-')) live++
      if (type === 'mutating') mutating++
      const p95 = estimateCommandDuration(history, entry.command)
      if (p95) {
        knownMs += p95
        byType[type] = (byType[type] ?? 0) + p95
      } else {
        unknown++
      }
    }
  }
  return { checks, known_ms: knownMs, unknown, by_type: byType, live, mutating, budget }
}

export function formatMatrixCost(cost = {}) {
  if (!cost.checks) return 'sin checks'
  const ms = Number(cost.known_ms) || 0
  const known = ms > 0
    ? `~${ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`}`
    : null
  const parts = [
    known,
    cost.unknown > 0 ? `${cost.unknown} sin historial` : null,
    cost.live > 0 ? `${cost.live} live` : null,
    cost.mutating > 0 ? `${cost.mutating} mutating` : null,
  ].filter(Boolean)
  return parts.join(' · ') || 'sin historial'
}

// Resume la causa de un fallo para consola/current.md. Si el check emite JSON
// con expected/actual, se usan esos campos; si no, las últimas líneas.
export function summarizeCheckOutput(output, max = 300) {
  const text = String(output ?? '').replace(/\r/g, '').trim()
  if (!text) return ''
  try {
    const json = JSON.parse(text)
    if (json && typeof json === 'object' && ('expected' in json || 'actual' in json)) {
      const expected = json.expected === undefined ? '?' : JSON.stringify(json.expected)
      const actual = json.actual === undefined ? '?' : JSON.stringify(json.actual)
      return `esperado=${expected} obtenido=${actual}`.slice(0, max)
    }
  } catch { /* salida no JSON */ }
  const lines = text.split('\n').map(line => line.trim()).filter(Boolean)
  const tail = lines.slice(-5).join(' | ')
  return tail.length > max ? `…${tail.slice(-max)}` : tail
}

export function checkCommandKey(command, expected = null) {
  return `${String(command ?? '').trim().replace(/\s+/g, ' ')}\u0000${JSON.stringify(expected)}`
}

function configuredTimeout(test, entry, budget, history, type) {
  return resolveCheckTimeout({ test, entry, type, budget, history }).timeout_ms
}

function defectOutcome({ command = null, error, issue = null } = {}) {
  return {
    status: 'check_defect',
    command,
    error,
    issue: issue ?? {
      check: null, command, file: null, line: null, column: null,
      error, kind: 'check_defect',
    },
    checkResult: { command, status: 'check_defect', error },
  }
}

export async function runMatrixChecks(qaMatrix, cwd = process.cwd(), options = {}) {
  const selection = selectMatrixTests(qaMatrix, {
    ...options,
    fileExists: options.fileExists ?? ((file) => existsSync(join(cwd, normalizeImpactPath(file)))),
  })
  const withCheck = selection.selected
    .map(test => ({ test, entries: testCheckEntries(test), type: inferCheckType(test) }))
    .filter(item => item.entries.length > 0)
  const skipped = selection.skipped
    .filter(test => testCheckEntries(test).length > 0)
    .map(test => test?.name)
  const selected = withCheck.map(entry => entry.test?.name)

  const budget = resolveExecutionBudget(options.execution)
  const tracker = createBudgetTracker({ budget })
  const history = options.durationHistory ?? await readDurationHistory(cwd)
  const suiteResults = suiteResultsMap(options.suiteResults)

  // El plan es la única fuente de decisión: qué corre, qué se deriva de la
  // suite y qué evidencia del mismo gate se consume. El ejecutor solo obedece.
  const plan = buildExecutionPlan({
    tests: withCheck,
    suiteResults: options.suiteResults,
    suiteInfo: options.suiteInfo,
    evidence: options.evidence ?? null,
    ledgerSkips: options.ledgerSkips ?? null,
    gateRunId: options.gateRunId ?? null,
    allowFailedReuse: options.allowFailedReuse !== false,
    requireEvidenceRunId: options.requireEvidenceRunId ?? null,
    budget,
  })
  const planOptions = executionPlanOptions(plan, { suiteResults: options.suiteResults })

  if (withCheck.length === 0) {
    return {
      ranAny: false,
      failed: 0,
      errors: [],
      failedTests: [],
      notRun: [],
      notRunCount: 0,
      deferred: [],
      deferredCount: 0,
      selected,
      skipped,
      impact: selection.changedFiles,
      environmentBlocked: false,
      infraError: false,
      failureKind: 'ok',
      issues: [],
      results: [],
      checkDefects: 0,
      budget_exceeded: false,
      budget: tracker.snapshot(),
      plan: {
        gate_run_id: plan.gate_run_id,
        suite: plan.suite,
        summary: plan.summary,
        duplicates: plan.duplicates,
        evidence: plan.evidence,
        budget: plan.budget,
      },
    }
  }

  const preexecuted = new Set(options.preexecuted ?? [])
  // El plan es el único puente: no hay evidencia/skip paralelos que puedan
  // contradecirlo.
  const derivedEvidence = planOptions.evidence
  const skipNames = new Set(planOptions.skipNames)
  const instrumentSuspect = new Set(options.instrumentSuspectCommands ?? [])
  // CLI-9: fast-fail de errores de instrumento (sintaxis/tipo SQL) repetidos.
  const failFastInstrument = options.failFastInstrument !== undefined
    ? options.failFastInstrument !== false
    : (options.execution?.fail_fast_instrument !== false)
  const instrumentFailedCommands = new Map()
  const blocks = groupIntoBlocks(withCheck, budget)

  let failed = 0
  let environmentBlocked = false
  let infraError = false
  let failureKind = null
  let checkDefects = 0
  let nextOrder = 0
  const errors = []
  const issues = []
  const failedTests = []
  const notRun = []
  const deferred = []
  const results = []
  const passedCommands = new Set()
  const commandRuns = new Map()
  // El historial alimenta el p95 del próximo gate. Se graba una vez al final
  // para no hacer read-modify-write por cada check (y para no ensuciar tests
  // que no lo piden).
  const historySamples = options.recordHistory === true ? [] : null

  const isMcpPolicyError = (message) => /no está en allowed_tools|no es read-only|allow_write=false|Servidor MCP no configurado|requiere "|variable de entorno requerida ausente|secreto requerido ausente/.test(String(message ?? ''))

  async function runMcpCleanupList(specs = [], timeoutMs = null) {
    for (const spec of specs) {
      try {
        const res = await callMcpTool({
          cwd,
          serverName: spec.server,
          toolName: spec.tool,
          args: spec.args ?? {},
          mode: 'write',
          timeoutMs,
        })
        if (res.isError) return `cleanup MCP falló: ${spec.server}/${spec.tool}`
      } catch (err) {
        return `cleanup MCP falló: ${spec.server}/${spec.tool}: ${err.message}`
      }
    }
    return null
  }

  // Ejecuta un comando y devuelve un resultado normalizado. No toca los
  // contadores globales: el caller decide cómo agregarlo. Esto permite
  // deduplicar por promesa y, si se habilita, ejecutar bloques read-only en
  // paralelo sin doble conteo.
  async function runCommand({ test, entry, name, suffix, type }) {
    const cmd = entry.command
    const timeout = () => configuredTimeout(test, entry, budget, history, type)

    // Check que consume el resultado de una suite ya ejecutada.
    const suiteName = entry.test_result || (entry.type === 'test_result' ? entry.name : null)
    if (suiteName) {
      const found = suiteResults.get(String(suiteName))
      if (!found) {
        // La etapa QA corre antes de la suite: un `test_result` no es un
        // defecto todavía. Gate 2 lo resuelve cuando ya hay resultados.
        if (options.deferSuiteChecks === true) {
          return {
            status: 'deferred', command: null,
            reason: `suite pendiente: ${suiteName}`,
            checkResult: { command: null, status: 'not_run', deferred: true, suite_result: suiteName },
          }
        }
        return defectOutcome({ command: null, error: `sin resultado de suite para "${suiteName}"` })
      }
      if (found.status === 'passed') {
        return {
          status: 'passed', command: null,
          checkResult: { command: null, status: 'passed', suite_result: suiteName },
        }
      }
      if (found.status === 'not_run') {
        return {
          status: 'not_run', command: null, reason: `suite: ${suiteName} not_run`,
          checkResult: { command: null, status: 'not_run', suite_result: suiteName },
        }
      }
      return {
        status: 'failed', command: null, error: `suite: ${suiteName} failed`,
        checkResult: { command: null, status: 'failed', suite_result: suiteName },
      }
    }

    // Si la suite ya ejecutó este mismo test, no se relanza el check.
    const planned = planCheckExecution({
      testName: name,
      entry,
      test,
      suiteResults,
      suiteInfo: options.suiteInfo,
      allowFailedReuse: options.allowFailedReuse !== false,
    })
    if (planned.action === 'reuse') {
      if (planned.status === 'passed') {
        console.log(`      ✓ reutilizado: la suite ya cubrió ${planned.matched.join(', ')}`)
        return {
          status: 'passed', command: cmd,
          checkResult: {
            command: cmd, status: 'passed', reused: true,
            reused_from: 'suite', matched: planned.matched,
          },
        }
      }
      if (planned.status === 'failed') {
        const detail = `suite: ${planned.matched.join(', ')} failed`
        return {
          status: 'failed', command: cmd, error: detail,
          checkResult: {
            command: cmd, status: 'failed',
            reused_from: 'suite', matched: planned.matched,
          },
        }
      }
    }

    // Check MCP nativo (`checks[].mcp`): el broker ejecuta la tool con
    // allowlist/read-only y el CLI evalúa `expected` estructurado. Los checks
    // write/mutantes exigen cleanup (shell o `cleanup_mcp`) y no se probean.
    if (entry.mcp) {
      const shellCleanupAll = cleanupCommands(entry.cleanup ?? test.cleanup)
      const mcpCleanupAll = [
        ...mcpCleanupSpecs(entry.cleanup_mcp),
        ...(entry.kind === 'verify' ? [] : mcpCleanupSpecs(test.cleanup_mcp)),
      ]
      if (entry.mutates && shellCleanupAll.length === 0 && mcpCleanupAll.length === 0) {
        return defectOutcome({ command: cmd, error: `check MCP mutante sin cleanup ejecutable: ${cmd}` })
      }
      if (entry.requiresClean) {
        for (const cleanup of shellCleanupAll) {
          const clean = await runShellCommand(cleanup, cwd, timeout(), options.env, options.shell)
          if (clean.code !== 0) {
            return defectOutcome({ command: cmd, error: `requires_clean: cleanup previo falló (código ${clean.code}): ${cleanup}` })
          }
        }
        const mcpErr = await runMcpCleanupList(mcpCleanupAll, timeout())
        if (mcpErr) return defectOutcome({ command: cmd, error: `requires_clean: ${mcpErr}` })
      }
      const startedAt = Date.now()
      let res
      try {
        res = await callMcpTool({
          cwd,
          serverName: entry.mcp.server,
          toolName: entry.mcp.tool,
          args: entry.mcp.args ?? {},
          mode: entry.mcp.mode ?? 'read',
          timeoutMs: timeout(),
        })
      } catch (err) {
        const message = String(err?.message ?? err)
        if (isMcpPolicyError(message)) {
          return defectOutcome({ command: cmd, error: `check MCP inválido (${entry.mcp.server}/${entry.mcp.tool}): ${message}` })
        }
        const failure = classifyFailure({
          code: /timeout/i.test(message) ? 124 : 1,
          output: message,
          timedOut: /timeout/i.test(message),
        })
        return {
          status: 'failed', command: cmd, error: `MCP ${entry.mcp.server}/${entry.mcp.tool}: ${message}`, failure,
          checkResult: { command: cmd, status: 'failed', error: message, mcp: { server: entry.mcp.server, tool: entry.mcp.tool, mode: entry.mcp.mode } },
        }
      }
      const normalized = mcpCallResultData(res)
      const expected = evaluateMcpExpected(entry.expected, {
        isError: res.isError === true,
        ...normalized,
      })
      const allowsError = entry.expected && typeof entry.expected === 'object' && !Array.isArray(entry.expected) &&
        entry.expected.is_error === true
      const durationMs = Number(res.duration_ms) > 0 ? Number(res.duration_ms) : (Date.now() - startedAt)
      const mcpMeta = { server: entry.mcp.server, tool: entry.mcp.tool, mode: entry.mcp.mode }
      let outcome
      if (res.isError === true && !allowsError) {
        const detail = summarizeCheckOutput(normalized.text) || 'sin detalle'
        const failure = classifyFailure({ code: 1, output: normalized.text })
        outcome = {
          status: 'failed', command: cmd, error: `MCP ${entry.mcp.server}/${entry.mcp.tool} devolvió error: ${detail}`,
          failure,
          checkResult: { command: cmd, status: 'failed', error: detail, mcp: mcpMeta },
        }
      } else if (!expected.ok) {
        outcome = defectOutcome({
          command: cmd,
          error: `expected MCP no se cumple: ${expected.mismatches.join('; ')}`,
        })
        outcome.checkResult.mcp = mcpMeta
      } else {
        outcome = {
          status: 'passed', command: cmd,
          checkResult: { command: cmd, status: 'passed', mcp: mcpMeta },
        }
      }
      outcome.duration_ms = durationMs
      outcome.at = new Date().toISOString()
      for (const cleanup of cleanupCommands(entry.cleanup)) {
        const clean = await runShellCommand(cleanup, cwd, timeout(), options.env, options.shell)
        if (clean.code !== 0) {
          const defect = defectOutcome({ command: cmd, error: `cleanup falló (código ${clean.code}): ${cleanup}` })
          defect.duration_ms = durationMs
          defect.at = outcome.at
          return defect
        }
      }
      const cleanupMcpErr = await runMcpCleanupList(mcpCleanupSpecs(entry.cleanup_mcp), timeout())
      if (cleanupMcpErr) {
        const defect = defectOutcome({ command: cmd, error: cleanupMcpErr })
        defect.duration_ms = durationMs
        defect.at = outcome.at
        return defect
      }
      return outcome
    }

    // Contrato de efectos: si muta, exige cleanup; si requiere estado
    // limpio, corre el cleanup antes de ejecutar.
    const effectiveCleanup = cleanupCommands(entry.cleanup ?? test.cleanup)
    if (entry.mutates && effectiveCleanup.length === 0) {
      return defectOutcome({
        command: cmd,
        error: `check mutante sin cleanup ejecutable: ${cmd}`,
      })
    }
    if (entry.requiresClean) {
      for (const cleanup of effectiveCleanup) {
        const clean = await runShellCommand(cleanup, cwd, timeout(), options.env, options.shell)
        if (clean.code !== 0) {
          return defectOutcome({
            command: cmd,
            error: `requires_clean: cleanup previo falló (código ${clean.code}): ${cleanup}`,
          })
        }
      }
    }

    // Preflight: un check mal formado no se ejecuta ni parece un fallo del
    // producto. El error identifica el test y el comando exacto.
    const preflight = preflightCheckResult(cmd, { cwd })
    if (preflight.skipped) {
      console.log(`      ↳ preflight omitido: ${preflight.reason ?? 'parser no disponible'}`)
    }
    if (preflight.errors.length > 0) {
      const detail = `check inválido: ${preflight.errors.join('; ')}`
      return defectOutcome({
        command: cmd,
        error: detail,
        issue: preflight.issues?.[0] ?? null,
      })
    }

    const signalCleanups = [...new Set([
      ...cleanupCommands(entry.cleanup),
      ...cleanupCommands(test.cleanup),
    ])]
    const onSignal = signalCleanups.length > 0
      ? (signal) => {
          for (const cleanup of signalCleanups) {
            spawnSync(cleanup, {
              cwd,
              env: options.env ?? process.env,
              shell: true,
              timeout: 30000,
              stdio: 'ignore',
            })
          }
          process.exit(signal === 'SIGTERM' ? 143 : 130)
        }
      : null
    if (onSignal) {
      process.once('SIGINT', onSignal)
      process.once('SIGTERM', onSignal)
    }
    const res = await runShellCommand(cmd, cwd, timeout(), options.env, options.shell)
    if (onSignal) {
      process.removeListener('SIGINT', onSignal)
      process.removeListener('SIGTERM', onSignal)
    }
    const durationMs = Number(res.duration_ms) > 0 ? Number(res.duration_ms) : null
    const finishedAt = res.finished_at ?? new Date().toISOString()

    let outcome
    const announcedDefect = checkDefectReason(res.output)
    if (res.code === CHECK_DEFECT_EXIT_CODE || announcedDefect) {
      outcome = defectOutcome({
        command: cmd,
        error: `check defect declarado por el instrumento: ${announcedDefect || 'sin detalle'}`,
      })
    } else if (res.code === NOT_RUN_EXIT_CODE) {
      const reason = notRunReason(res.output) || 'el check declaró precondición no cumplida'
      console.log(`      ↳ not_run: ${reason}`)
      outcome = {
        status: 'not_run', command: cmd, reason,
        checkResult: { command: cmd, status: 'not_run', reason },
      }
    } else {
      const expected = evaluateExpected(entry.expected, res)
      const expectedExit = typeof entry.expected === 'object' && entry.expected?.exit_code !== undefined
        ? Number(entry.expected.exit_code)
        : undefined
      const exitMatchesExpected = expectedExit !== undefined && expectedExit === Number(res.code)
      if (res.code !== 0 && !exitMatchesExpected) {
        const failure = classifyFailure({
          code: res.code,
          output: res.output,
          outcome: res.outcome,
          timedOut: res.timedOut,
          stalled: res.stalled,
          queueTimedOut: res.queueTimedOut,
        })
        const cause = summarizeCheckOutput(res.output)
        const instrumentSig = failFastInstrument ? instrumentFailureSignature(res.output) : null
        // Si el check ya falló en la validación pre-implementación, el
        // producto no puede ser el culpable: es defecto de instrumento.
        if (instrumentSig) {
          instrumentFailedCommands.set(cmd, instrumentSig)
          outcome = defectOutcome({
            command: cmd,
            error: `check defect de instrumento (${instrumentSig}): ` +
              `código ${res.code}${cause ? `: ${cause}` : ''} - ${cmd}`,
          })
        } else if (instrumentSuspect.has(cmd)) {
          outcome = defectOutcome({
            command: cmd,
            error: `falló en validación pre-implementación (no se atribuye al producto): ` +
              `código ${res.code}${cause ? `: ${cause}` : ''} — ${cmd}`,
          })
        } else {
          const label = failure.kind === 'auth_failed'
            ? 'auth_failed: '
            : (failure.environmentBlocked ? 'environment_blocked: ' : '')
          const detail = cause
            ? `${label}código ${res.code}: ${cause}`
            : `${label}código ${res.code}: sin salida`
          outcome = {
            status: 'failed', command: cmd, error: detail, failure,
            checkResult: { command: cmd, status: 'failed', error: detail },
          }
        }
      } else if (!expected.ok) {
        outcome = defectOutcome({
          command: cmd,
          error: `expected no se cumple: ${expected.mismatches.join('; ')}`,
        })
      } else {
        outcome = {
          status: 'passed', command: cmd,
          checkResult: { command: cmd, status: 'passed' },
        }
      }
    }

    outcome.duration_ms = durationMs
    outcome.at = finishedAt

    // Cleanup obligatorio del entry: se ejecuta después del check, incluso
    // si falló. El cleanup del test se ejecuta una sola vez al final.
    for (const cleanup of cleanupCommands(entry.cleanup)) {
      const clean = await runShellCommand(cleanup, cwd, timeout(), options.env, options.shell)
      if (clean.code !== 0) {
        const defect = defectOutcome({
          command: cmd,
          error: `cleanup falló (código ${clean.code}): ${cleanup}`,
        })
        defect.duration_ms = durationMs
        defect.at = finishedAt
        return defect
      }
    }
    return outcome
  }

  // Un comando idéntico dentro del mismo gate se ejecuta una sola vez si
  // pasó. Si falló, cada check que lo declara conserva su propio fallo (no se
  // silencia un test por el resultado de otro).
  async function executeEntry({ test, entry, name, suffix, type }) {
    const cmd = entry.command
    if (!cmd) return runCommand({ test, entry, name, suffix, type })
    if (failFastInstrument && instrumentFailedCommands.has(cmd)) {
      const sig = instrumentFailedCommands.get(cmd)
      const reason = `fast-fail instrumento (${sig}): el mismo comando ya falló como check_defect`
      console.log(`      ⏭ ${reason}`)
      return {
        status: 'not_run', command: cmd, reason,
        checkResult: { command: cmd, status: 'not_run', reason },
      }
    }
    // Live y mutating no se deduplican a ciegas: el estado externo/efectos
    // pueden hacer que el mismo comando no sea equivalente entre TCs.
    const noDedupe = entry.mutates === true || entry.requiresClean === true ||
      test?.mutates === true || test?.requires_clean === true ||
      ['live-db', 'live-api', 'live-ui', 'mutating'].includes(type)
    if (noDedupe) return runCommand({ test, entry, name, suffix, type })
    const commandKey = checkCommandKey(cmd, entry.expected ?? null)
    if (preexecuted.has(commandKey)) {
      console.log(`      ↳ reutilizado: mismo comando ya pasó en esta corrida`)
      return {
        status: 'passed', command: cmd, reused: true,
        checkResult: { command: cmd, status: 'passed', reused: true },
      }
    }
    if (passedCommands.has(commandKey)) {
      console.log(`      ↳ reutilizado: mismo comando ya pasó en esta corrida`)
      return {
        status: 'passed', command: cmd, reused: true,
        checkResult: { command: cmd, status: 'passed', reused: true },
      }
    }
    const running = commandRuns.get(commandKey)
    if (running) {
      const shared = await running
      if (shared.status === 'passed') {
        console.log(`      ↳ reutilizado: mismo comando ya pasó en esta corrida`)
        return {
          ...shared, reused: true,
          checkResult: { ...shared.checkResult, reused: true },
        }
      }
    }
    const promise = runCommand({ test, entry, name, suffix, type })
    commandRuns.set(commandKey, promise)
    const outcome = await promise
    if (outcome.status === 'passed') passedCommands.add(commandKey)
    return outcome
  }

  async function runOne({ test, entries }, block) {
    const type = block.type
    const name = test.name ?? 'sin-nombre'
    const order = nextOrder++
    const exclusiveCommands = entries.filter(entry => entry.exclusive).map(entry => entry.command)

    // El reuso no consume presupuesto: no ejecuta nada.
    if (skipNames.has(name)) {
      console.log(`  ● matrix check [${name}]: reutilizado (resume, input sin cambios)`)
      results.push({
        check: name, status: 'passed', checks: [],
        exclusive: exclusiveCommands, reused: true, __order: order,
      })
      return
    }
    const prior = derivedEvidence.get(name)
    if (prior) {
      const priorChecks = Array.isArray(prior.checks) ? prior.checks : []
      if (prior.status === 'passed') {
        console.log(`  - matrix check [${name}]: reutilizado de la etapa QA`)
        results.push({
          check: name, status: 'passed', checks: priorChecks,
          exclusive: exclusiveCommands, reused: true, reused_from: 'qa', __order: order,
        })
        return
      }
      if (prior.status === 'not_run') {
        const reason = prior.reason ?? 'no ejecutado en la etapa QA'
        notRun.push({ name, reason, command: prior.command ?? null, kind: 'not_run' })
        results.push({
          check: name, status: 'not_run', reason, checks: priorChecks,
          exclusive: exclusiveCommands, reused: true, reused_from: 'qa', __order: order,
        })
        return
      }
      if (prior.status === 'budget_exceeded') {
        const reason = prior.reason ?? 'presupuesto agotado en la etapa QA'
        notRun.push({ name, reason, command: null, kind: 'budget_exceeded' })
        results.push({
          check: name, status: 'budget_exceeded', reason, budget_exceeded: true,
          checks: priorChecks, exclusive: exclusiveCommands, reused: true, reused_from: 'qa', __order: order,
        })
        return
      }
      const detail = prior.error ?? prior.reason ?? `estado QA: ${prior.status}`
      if (prior.status === 'check_defect') {
        checkDefects++
        failed++
        errors.push(`matrix check "${name}" check defect (etapa QA): ${detail}`)
        failedTests.push({ name, error: detail, kind: 'check_defect' })
        results.push({
          check: name, status: 'check_defect', checks: priorChecks,
          error: detail, exclusive: exclusiveCommands, reused: true, reused_from: 'qa', __order: order,
        })
      } else {
        failed++
        errors.push(`matrix check "${name}" falló (etapa QA): ${detail}`)
        failedTests.push({ name, error: detail, kind: 'test_failed' })
        results.push({
          check: name, status: prior.status === 'failed' ? 'failed' : (prior.status ?? 'failed'),
          checks: priorChecks, error: detail, exclusive: exclusiveCommands,
          reused: true, reused_from: 'qa', __order: order,
        })
      }
      return
    }

    // Presupuesto: un bloque agotado no arranca más checks de ese bloque;
    // otros bloques siguen. Un gate agotado detiene todo.
    const estimate = entries
      .map(entry => estimateCheckDurationMs({ entry, type, budget, history }))
      .reduce((sum, value) => sum + (value ?? 0), 0) || null
    const allowed = tracker.canRun({ key: type, type, estimateMs: estimate })
    if (!allowed.allowed) {
      console.log(`  - matrix check [${name}]: ${allowed.reason}`)
      notRun.push({ name, reason: allowed.reason, command: null, kind: 'budget_exceeded' })
      results.push({
        check: name, status: 'budget_exceeded', reason: allowed.reason, budget_exceeded: true,
        checks: [], exclusive: exclusiveCommands, __order: order,
      })
      return
    }

    const pre = preconditionOf(test)
    if (pre) {
      const preTimeout = resolveCheckTimeout({
        test, entry: { command: pre.command }, type, budget, history,
      }).timeout_ms
      const preResult = await runShellCommand(pre.command, cwd, preTimeout ?? test?.timeout_ms ?? null, options.env, options.shell)
      if (preResult.code !== 0) {
        const preSig = failFastInstrument ? instrumentFailureSignature(preResult.output) : null
        if (preSig) {
          const detail = `check defect de instrumento en precondition (${preSig}): ` +
            `${summarizeCheckOutput(preResult.output) || pre.command} - ${pre.command}`
          instrumentFailedCommands.set(pre.command, preSig)
          failed++
          checkDefects++
          errors.push(`matrix check "${name}" check defect: ${detail}`)
          issues.push({
            check: name, command: pre.command, file: null, line: null, column: null,
            error: detail, kind: 'check_defect',
          })
          failedTests.push({ name, error: detail, kind: 'check_defect' })
          results.push({
            check: name, status: 'check_defect', checks: [], error: detail,
            exclusive: exclusiveCommands, __order: order,
          })
          console.log(`      ⏭ check defect (precondition): ${detail}`)
          return
        }
        const reason = pre.reason || summarizeCheckOutput(preResult.output) || 'precondición no cumplida'
        notRun.push({ name, reason, command: pre.command, kind: 'not_run' })
        results.push({ check: name, status: 'not_run', reason, checks: [], exclusive: exclusiveCommands, __order: order })
        console.log(`      ↳ not_run (precondición): ${reason}`)
        return
      }
    }

    const failures = []
    const checkResults = []
    let testNotRun = null
    let testDeferred = null
    let testDefect = false

    for (const [index, entry] of entries.entries()) {
      const suffix = entries.length > 1 ? ` (${index + 1}/${entries.length})` : ''
      console.log(`  ● matrix check [${name}]${suffix}: ${entry.command}`)
      const outcome = await executeEntry({ test, entry, name, suffix, type })

      if (outcome.checkResult) checkResults.push(outcome.checkResult)
      if (historySamples && outcome.command && outcome.duration_ms &&
        ['passed', 'failed'].includes(outcome.status)) {
        historySamples.push({
          command: outcome.command,
          duration_ms: outcome.duration_ms,
          status: outcome.status,
          at: outcome.at,
        })
      }

      if (outcome.status === 'passed') {
        continue
      }
      if (outcome.status === 'not_run') {
        testNotRun = outcome.reason
        notRun.push({
          name, reason: outcome.reason, command: outcome.command ?? entry.command ?? null,
          suffix, kind: 'not_run',
        })
        continue
      }
      if (outcome.status === 'deferred') {
        testDeferred = outcome.reason
        deferred.push({ name, reason: outcome.reason, command: null })
        continue
      }
      if (outcome.status === 'check_defect') {
        failed++
        checkDefects++
        testDefect = true
        failures.push(`check defect — ${outcome.error}`)
        errors.push(`matrix check "${name}"${suffix} check defect: ${outcome.error}`)
        issues.push(outcome.issue
          ? { ...outcome.issue, check: name, command: outcome.command ?? entry.command ?? null }
          : {
              check: name, command: outcome.command ?? entry.command ?? null,
              file: null, line: null, column: null,
              error: outcome.error, kind: 'check_defect',
            })
        console.log(`      ↳ check defect: ${outcome.error}`)
        continue
      }

      // status === 'failed'
      failed++
      environmentBlocked ||= outcome.failure?.environmentBlocked === true
      infraError ||= outcome.failure?.infra === true
      // Preserva auth_failed: el retry loop necesita el mensaje de token
      // y no debe degradarlo a environment_blocked genérico.
      if (outcome.failure?.kind === 'auth_failed') failureKind = 'auth_failed'
      else if (!failureKind && !['test_failed', 'ok'].includes(outcome.failure?.kind)) {
        failureKind = outcome.failure?.kind ?? null
      }
      errors.push(`matrix check "${name}"${suffix} falló (${outcome.error}): ${outcome.command ?? entry.command}`)
      failures.push(`${outcome.error} — ${outcome.command ?? entry.command}`)
      issues.push({
        check: name, command: outcome.command ?? entry.command ?? null,
        file: null, line: null, column: null, error: outcome.error, kind: 'test_failed',
      })
      console.log(`      ↳ ${outcome.error}`)
    }

    // Cleanup de nivel test: una vez por test, no una vez por entry.
    for (const cleanup of cleanupCommands(test.cleanup)) {
      const clean = await runShellCommand(
        cleanup,
        cwd,
        configuredTimeout(test, { command: cleanup }, budget, history, type),
        options.env,
        options.shell,
      )
      if (clean.code !== 0) {
        testDefect = true
        failed++
        const detail = `cleanup del test falló (código ${clean.code}): ${cleanup}`
        failures.push(`check defect — ${detail}`)
        errors.push(`matrix check "${name}" ${detail}`)
      }
    }
    const testMcpCleanupErr = await runMcpCleanupList(
      mcpCleanupSpecs(test.cleanup_mcp),
      resolveCheckTimeout({ test, entry: {}, type, budget, history }).timeout_ms ?? test?.timeout_ms ?? null
    )
    if (testMcpCleanupErr) {
      testDefect = true
      failed++
      const detail = `cleanup MCP del test falló: ${testMcpCleanupErr}`
      failures.push(`check defect — ${detail}`)
      errors.push(`matrix check "${name}" ${detail}`)
    }

    if (testDefect) {
      failedTests.push({ name, error: failures.join('\n'), kind: 'check_defect' })
      results.push({
        check: name, status: 'check_defect', checks: checkResults,
        error: failures.join('\n'), exclusive: exclusiveCommands, __order: order,
      })
    } else if (failures.length > 0) {
      failedTests.push({ name, error: failures.join('\n'), kind: 'test_failed' })
      results.push({
        check: name, status: 'failed', checks: checkResults,
        error: failures.join('\n'), exclusive: exclusiveCommands, __order: order,
        // Si el test además tiene un `test_result` diferido, la evidencia QA
        // no lo cubre: Gate 2 debe volver a ejecutar el test completo.
        deferred: Boolean(testDeferred),
      })
    } else if (testDeferred) {
      results.push({
        check: name, status: 'not_run', reason: testDeferred, deferred: true,
        checks: checkResults, exclusive: exclusiveCommands, __order: order,
      })
    } else if (testNotRun) {
      results.push({
        check: name, status: 'not_run', reason: testNotRun,
        checks: checkResults, exclusive: exclusiveCommands, __order: order,
      })
    } else {
      results.push({
        check: name, status: 'passed', checks: checkResults,
        exclusive: exclusiveCommands, __order: order,
      })
    }
  }

  for (const block of blocks) {
    const concurrency = block.parallel ? block.concurrency : 1
    if (concurrency > 1) {
      await runPool(block.items, item => runOne(item, block), concurrency)
    } else {
      for (const item of block.items) await runOne(item, block)
    }
  }

  if (historySamples && historySamples.length > 0) {
    await appendTimeoutSamples(cwd, historySamples).catch(() => {})
  }

  // La salida conserva el orden de la matriz aunque el bloque haya corrido en
  // paralelo. El orden es interno: no se filtra al artefacto.
  results.sort((a, b) => (a.__order ?? 0) - (b.__order ?? 0))
  for (const result of results) delete result.__order

  const budgetExceeded = notRun.some(item => item.kind === 'budget_exceeded')
  return {
    ranAny: true,
    failed,
    errors,
    failedTests,
    notRun,
    notRunCount: notRun.length,
    deferred,
    deferredCount: deferred.length,
    selected,
    skipped,
    impact: selection.changedFiles,
    environmentBlocked,
    infraError,
    issues,
    results,
    checkDefects,
    budget_exceeded: budgetExceeded,
    budget: tracker.snapshot(),
    plan: {
      gate_run_id: plan.gate_run_id,
      suite: plan.suite,
      summary: plan.summary,
      duplicates: plan.duplicates,
      evidence: plan.evidence,
      budget: plan.budget,
    },
    failureKind: checkDefects > 0
      ? 'check_defect'
      : (failureKind ?? (environmentBlocked
        ? 'environment_blocked'
        : (infraError ? 'tool_timeout' : (failed > 0 ? 'test_failed' : (notRun.length > 0
          ? (budgetExceeded ? 'budget_exceeded' : 'not_run')
          : 'ok'))))),
  }
}
