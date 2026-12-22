import { suiteResultsMap } from './testResults.js'

function normalize(value) {
  return String(value ?? '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+$/, '')
    .trim()
}

function normalizeCommand(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ')
}

// Identidad estable de un paso de ejecución. Un check es el par
// (test, índice, comando normalizado): dos entradas idénticas en el mismo test
// son el mismo paso y no se ejecutan dos veces.
export function checkId({ test = null, checkIndex = 0, command = '' } = {}) {
  return [normalize(test), String(checkIndex), normalizeCommand(command)].join('\u0000')
}

function tokenize(command) {
  const out = []
  let current = ''
  let quote = null
  for (const char of String(command ?? '')) {
    if (quote) {
      if (char === quote) quote = null
      else current += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (/\s/.test(char)) {
      if (current) { out.push(current); current = '' }
      continue
    }
    current += char
  }
  if (current) out.push(current)
  return out
}

// Reconoce comandos de un runner conocido. Hoy: Playwright.
// `npx playwright test <target> [-g|--grep <selector>]`
export function parseRunnerCommand(command) {
  const tokens = tokenize(command)
  const idx = tokens.findIndex(token => token === 'playwright')
  if (idx < 0 || tokens[idx + 1] !== 'test') return null
  let target = null
  let selector = null
  for (let i = idx + 2; i < tokens.length; i++) {
    const token = tokens[i]
    if (token === '-g' || token === '--grep') {
      selector = tokens[i + 1] ?? null
      i++
      continue
    }
    if (token.startsWith('--grep=')) {
      selector = token.slice('--grep='.length)
      continue
    }
    if (!token.startsWith('-') && target === null) target = token
  }
  if (!target) return null
  return { runner: 'playwright', target: normalize(target), selector }
}

function matchesSelector(name, selector) {
  if (!selector) return false
  try {
    return new RegExp(selector, 'i').test(name)
  } catch {
    return normalize(name).toLowerCase() === normalize(selector).toLowerCase()
  }
}

export function suiteCoverage(suiteResults, { testName = null, selector = null } = {}) {
  const map = suiteResultsMap(suiteResults)
  if (map.size === 0) return null
  const names = [...map.keys()]
  let matched = []
  if (selector) {
    matched = names.filter(name => matchesSelector(name, selector))
  } else if (testName) {
    const wanted = normalize(testName).toLowerCase()
    matched = names.filter(name => normalize(name).toLowerCase() === wanted)
    if (matched.length === 0) matched = names.filter(name => matchesSelector(name, testName))
  } else {
    matched = names
  }
  if (matched.length === 0) return null
  const statuses = matched.map(name => map.get(name)?.status ?? 'failed')
  if (statuses.some(status => status === 'failed')) return { status: 'failed', matched }
  if (statuses.some(status => status === 'not_run')) return { status: 'not_run', matched }
  return { status: 'passed', matched }
}

// Decide si un check se puede resolver con la suite ya ejecutada.
// Solo deduplica cuando el comando pertenece al mismo runner y target.
export function planCheckExecution({
  testName,
  entry,
  test = null,
  suiteResults,
  suiteInfo = null,
  allowFailedReuse = true,
} = {}) {
  if (!suiteInfo || !entry?.command) return { action: 'run' }
  // La suite no ejecuta cleanup ni valida `expected` propios del check.
  if (test?.mutates || test?.requires_clean || test?.cleanup) return { action: 'run' }
  if (entry?.mutates || entry?.requires_clean || entry?.cleanup) return { action: 'run' }
  const expected = entry?.expected
  const hasExpected = expected !== undefined && expected !== null &&
    (typeof expected === 'object' ? Object.keys(expected).length > 0 : String(expected).trim() !== '')
  if (hasExpected) return { action: 'run' }

  const parsed = parseRunnerCommand(entry.command)
  if (!parsed || parsed.runner !== suiteInfo.runner) return { action: 'run' }
  if (!parsed.target || !suiteInfo.target) return { action: 'run' }
  if (normalize(parsed.target) !== normalize(suiteInfo.target)) return { action: 'run' }

  const coverage = suiteCoverage(suiteResults, {
    testName,
    selector: parsed.selector,
  })
  if (!coverage) return { action: 'run' }
  if (coverage.status === 'passed') return { action: 'reuse', status: 'passed', ...coverage }
  if (coverage.status === 'failed' && allowFailedReuse) return { action: 'reuse', status: 'failed', ...coverage }
  return { action: 'run' }
}

function evidenceEntry(evidence, testName) {
  if (!evidence) return null
  if (evidence instanceof Map) return evidence.get(testName) ?? null
  if (typeof evidence === 'object') return evidence[testName] ?? null
  return null
}

// Construye el plan único de un gate. Es puro: no ejecuta nada, solo decide
// qué pasos corren y cuáles se derivan de evidencia ya producida en el mismo
// `gate_run_id` o de una suite ya ejecutada.
//
// `tests` es [{ test, entries }] con `entries` ya resueltas por
// `testCheckEntries` (matrixChecks) para no duplicar la normalización.
export function buildExecutionPlan({
  tests = [],
  suiteResults = null,
  suiteInfo = null,
  evidence = null,
  ledgerSkips = null,
  gateRunId = null,
  allowFailedReuse = true,
  requireEvidenceRunId = null,
  budget = null,
} = {}) {
  const steps = []
  const duplicates = []
  const seen = new Set()
  const skipNames = new Set(Array.isArray(ledgerSkips) ? ledgerSkips : [])
  // La evidencia solo se consume si fue producida por el mismo gate_run_id.
  const evidenceRunMatches = !requireEvidenceRunId || requireEvidenceRunId === gateRunId

  const suiteStep = suiteInfo
    ? {
        kind: 'suite',
        id: `suite\u0000${suiteInfo.runner ?? 'runner'}\u0000${normalize(suiteInfo.target)}`,
        action: suiteResults ? 'reuse' : 'run',
        runner: suiteInfo.runner ?? null,
        target: suiteInfo.target ?? null,
        status: suiteResults ? 'ran' : null,
      }
    : null
  if (suiteStep) steps.push(suiteStep)

  for (const { test, entries } of tests) {
    const name = test?.name ?? 'sin-nombre'
    const prior = evidenceRunMatches ? evidenceEntry(evidence, name) : null
    if (skipNames.has(name)) {
      steps.push({
        kind: 'derived', id: `skip\u0000${normalize(name)}`, action: 'reuse',
        from: 'ledger', status: 'passed', test: name, command: null,
      })
      continue
    }
    if (prior && prior.status) {
      steps.push({
        kind: 'derived', id: `qa\u0000${normalize(name)}`, action: 'reuse',
        from: 'qa', status: prior.status, test: name, command: null,
        reason: prior.reason ?? null,
      })
      continue
    }
    for (const [index, entry] of (entries ?? []).entries()) {
      const id = checkId({ test: name, checkIndex: index, command: entry?.command })
      if (seen.has(id)) {
        duplicates.push({ id, test: name, checkIndex: index, command: entry?.command ?? null })
        continue
      }
      seen.add(id)
      const planned = planCheckExecution({
        testName: name,
        entry,
        test,
        suiteResults,
        suiteInfo,
        allowFailedReuse,
      })
      if (planned.action === 'reuse') {
        steps.push({
          kind: 'derived', id, action: 'reuse', from: 'suite',
          status: planned.status, test: name, checkIndex: index,
          command: entry?.command ?? null, matched: planned.matched ?? [],
        })
        continue
      }
      steps.push({
        kind: 'check', id, action: 'run', from: null, status: null,
        test: name, checkIndex: index, command: entry?.command ?? null,
        expected: entry?.expected ?? null,
      })
    }
  }

  const runSteps = steps.filter(step => step.kind === 'check')
  const derived = steps.filter(step => step.kind === 'derived')
  const runTests = [...new Set(runSteps.map(step => step.test))]
  const derivedTests = [...new Set(derived.map(step => step.test))]
  const suiteSteps = steps.filter(step => step.kind === 'suite')

  return {
    gate_run_id: gateRunId,
    suite: suiteStep,
    steps,
    run: runSteps,
    derived,
    duplicates,
    // Contrato del plan: evidencia consumida y presupuesto aplicado, para que
    // el artefacto y el log no dependan de estado externo.
    evidence: evidence
      ? { provided: true, run_id: requireEvidenceRunId ?? gateRunId, count: derived.filter(step => step.from === 'qa').length }
      : { provided: false, run_id: null, count: 0 },
    budget,
    summary: {
      total: steps.length,
      run: runSteps.length,
      derived: derived.length,
      suite: suiteSteps.length,
      run_tests: runTests.length,
      derived_tests: derivedTests.length,
    },
  }
}

// Traduce el plan al contrato que ya entiende `runMatrixChecks`. El ejecutor
// sigue siendo el dueño de los efectos; el plan solo decide qué corresponde.
export function executionPlanOptions(plan = {}, { suiteResults = null } = {}) {
  const runTests = new Set((plan.run ?? []).map(step => step.test))
  const ledgerSkips = new Set(
    (plan.derived ?? []).filter(step => step.from === 'ledger').map(step => step.test)
  )
  const qaEvidence = new Map(
    (plan.derived ?? [])
      .filter(step => step.from === 'qa')
      .map(step => [step.test, { check: step.test, status: step.status, reason: step.reason ?? null, checks: [] }])
  )
  return {
    onlyNames: [...runTests],
    skipNames: [...ledgerSkips],
    evidence: qaEvidence,
    suiteResults: suiteResults ?? null,
    suiteInfo: plan.suite
      ? { runner: plan.suite.runner, target: plan.suite.target, selector: null }
      : null,
  }
}
