import {
  parseRunnerCommand,
  suiteCoverage,
  planCheckExecution,
  checkId,
  buildExecutionPlan,
  executionPlanOptions,
} from '../../src/qa/executionPlan.js'

const suiteInfo = {
  runner: 'playwright',
  target: 'progress/P-1/playwright',
  selector: null,
}

const suiteResults = new Map([
  ['AT-1', { name: 'AT-1', status: 'passed' }],
  ['AT-2', { name: 'AT-2', status: 'failed' }],
])

describe('executionPlan', () => {
  test('parsea el runner y el selector -g', () => {
    expect(parseRunnerCommand('npx playwright test progress/P-1/playwright -g "AT-1"')).toMatchObject({
      runner: 'playwright',
      target: 'progress/P-1/playwright',
      selector: 'AT-1',
    })
    expect(parseRunnerCommand('npx playwright test --reporter=json')).toBeNull()
  })

  test('suiteCoverage matchea por nombre y por selector', () => {
    expect(suiteCoverage(suiteResults, { testName: 'AT-1' })).toMatchObject({ status: 'passed' })
    expect(suiteCoverage(suiteResults, { selector: 'AT-2' })).toMatchObject({ status: 'failed' })
    expect(suiteCoverage(suiteResults, { testName: 'AT-9' })).toBeNull()
  })

  test('reutiliza el check si la suite cubrió el mismo test', () => {
    expect(planCheckExecution({
      testName: 'AT-1',
      entry: { command: 'npx playwright test progress/P-1/playwright -g "AT-1"' },
      suiteResults,
      suiteInfo,
    })).toMatchObject({ action: 'reuse', status: 'passed' })
  })

  test('no reutiliza si cambia el target, hay expected o muta estado', () => {
    expect(planCheckExecution({
      testName: 'AT-1',
      entry: { command: 'npx playwright test progress/OTRO/playwright -g "AT-1"' },
      suiteResults,
      suiteInfo,
    })).toMatchObject({ action: 'run' })
    expect(planCheckExecution({
      testName: 'AT-1',
      entry: { command: 'npx playwright test progress/P-1/playwright -g "AT-1"', expected: { exit_code: 0 } },
      suiteResults,
      suiteInfo,
    })).toMatchObject({ action: 'run' })
    expect(planCheckExecution({
      testName: 'AT-1',
      entry: { command: 'npx playwright test progress/P-1/playwright -g "AT-1"', mutates: true },
      suiteResults,
      suiteInfo,
    })).toMatchObject({ action: 'run' })
  })

  test('en retry no reutiliza un fallo: deja correr el check', () => {
    expect(planCheckExecution({
      testName: 'AT-2',
      entry: { command: 'npx playwright test progress/P-1/playwright -g "AT-2"' },
      suiteResults,
      suiteInfo,
      allowFailedReuse: true,
    })).toMatchObject({ action: 'reuse', status: 'failed' })
    expect(planCheckExecution({
      testName: 'AT-2',
      entry: { command: 'npx playwright test progress/P-1/playwright -g "AT-2"' },
      suiteResults,
      suiteInfo,
      allowFailedReuse: false,
    })).toMatchObject({ action: 'run' })
  })

  test('checkId es estable y normaliza comando/espacios', () => {
    const a = checkId({ test: 'AT-1', checkIndex: 0, command: '  node   -e "ok" ' })
    const b = checkId({ test: 'AT-1', checkIndex: 0, command: 'node -e "ok"' })
    const c = checkId({ test: 'AT-1', checkIndex: 1, command: 'node -e "ok"' })
    expect(a).toBe(b)
    expect(a).not.toBe(c)
  })

  test('construye un plan único: run, derivado de suite, QA y ledger', () => {
    const tests = [
      {
        test: { name: 'AT-RUN', artifact: 'src/a.js' },
        entries: [{ command: 'node -e "process.exit(0)"' }],
      },
      {
        test: { name: 'AT-SUITE', artifact: 'src/a.js' },
        entries: [{ command: 'npx playwright test progress/P-1/playwright -g "AT-1"' }],
      },
      {
        test: { name: 'AT-QA', artifact: 'src/a.js' },
        entries: [{ command: 'node -e "process.exit(0)"' }],
      },
      {
        test: { name: 'AT-LEDGER', artifact: 'src/a.js' },
        entries: [{ command: 'node -e "process.exit(0)"' }],
      },
    ]
    const plan = buildExecutionPlan({
      tests,
      suiteResults,
      suiteInfo,
      evidence: new Map([['AT-QA', { check: 'AT-QA', status: 'passed' }]]),
      ledgerSkips: ['AT-LEDGER'],
      gateRunId: 'tests:1',
    })

    expect(plan.gate_run_id).toBe('tests:1')
    expect(plan.suite).toMatchObject({ kind: 'suite', action: 'reuse' })
    expect(plan.run.map(step => step.test)).toEqual(['AT-RUN'])
    expect(plan.derived.map(step => `${step.test}:${step.from}`).sort()).toEqual([
      'AT-LEDGER:ledger',
      'AT-QA:qa',
      'AT-SUITE:suite',
    ])
    expect(plan.summary).toMatchObject({ run: 1, derived: 3, suite: 1 })
  })

  test('el plan deduplica pasos idénticos y los reporta', () => {
    const plan = buildExecutionPlan({
      tests: [
        { test: { name: 'AT-DUP' }, entries: [{ command: 'echo ok' }] },
        { test: { name: 'AT-DUP' }, entries: [{ command: 'echo   ok' }] },
      ],
    })
    expect(plan.run).toHaveLength(1)
    expect(plan.duplicates).toHaveLength(1)
    expect(plan.duplicates[0]).toMatchObject({ test: 'AT-DUP', checkIndex: 0 })
  })

  test('no consume evidencia de otro gate_run_id', () => {
    const plan = buildExecutionPlan({
      tests: [{ test: { name: 'AT-QA' }, entries: [{ command: 'echo ok' }] }],
      evidence: new Map([['AT-QA', { check: 'AT-QA', status: 'passed' }]]),
      gateRunId: 'tests:2',
      requireEvidenceRunId: 'tests:1',
    })
    expect(plan.run.map(step => step.test)).toEqual(['AT-QA'])
  })

  test('executionPlanOptions traduce el plan al contrato del ejecutor', () => {
    const plan = buildExecutionPlan({
      tests: [
        { test: { name: 'AT-RUN' }, entries: [{ command: 'echo run' }] },
        { test: { name: 'AT-QA' }, entries: [{ command: 'echo qa' }] },
        { test: { name: 'AT-LEDGER' }, entries: [{ command: 'echo ledger' }] },
      ],
      evidence: new Map([['AT-QA', { check: 'AT-QA', status: 'passed' }]]),
      ledgerSkips: ['AT-LEDGER'],
      suiteInfo,
      suiteResults,
    })
    const options = executionPlanOptions(plan, { suiteResults })
    expect(options.onlyNames).toEqual(['AT-RUN'])
    expect(options.skipNames).toEqual(['AT-LEDGER'])
    expect(options.evidence.get('AT-QA')).toMatchObject({ status: 'passed' })
    expect(options.suiteInfo).toMatchObject({ runner: 'playwright', target: 'progress/P-1/playwright' })
    expect(options.suiteResults).toBe(suiteResults)
  })
})
