import { existsSync, mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  testCheckCommands,
  testCheckEntries,
  hasMatrixCheck,
  runMatrixChecks,
  summarizeCheckOutput,
  estimateMatrixCost,
  formatMatrixCost,
} from '../../src/qa/matrixChecks.js'
import { readTimeoutSamples } from '../../src/qa/timeouts.js'

describe('matrix checks - varios asserts dentro de un test', () => {
  test('testCheckCommands acepta checks string/objeto y cae a check singular', () => {
    expect(testCheckCommands({
      checks: ['node -e "process.exit(0)"', { name: 'db', command: 'echo ok' }],
    })).toEqual(['node -e "process.exit(0)"', 'echo ok'])
    expect(testCheckCommands({ check: 'echo ok' })).toEqual(['echo ok'])
    expect(testCheckCommands({ checks: [] })).toEqual([])
  })

  test('ordena setup → action → verify', () => {
    const entries = testCheckEntries({
      checks: [
        { command: 'echo verify', kind: 'verify' },
        { command: 'echo action', kind: 'action' },
        { command: 'echo setup', kind: 'setup' },
      ],
    })
    expect(entries.map(entry => entry.command)).toEqual([
      'echo setup', 'echo action', 'echo verify',
    ])
  })

  test('un check verify no hereda mutates/cleanup del test', () => {
    const entries = testCheckEntries({
      mutates: true,
      cleanup: 'echo cleanup',
      checks: [
        { command: 'echo action', kind: 'action' },
        { command: 'echo verify', kind: 'verify', read_only: true },
      ],
    })
    expect(entries[0].mutates).toBe(true)
    expect(entries[0].cleanup).toBeUndefined()
    expect(entries[1].mutates).toBe(false)
    expect(entries[1].cleanup).toBeUndefined()
    expect(entries[1].readOnly).toBe(true)
    expect(hasMatrixCheck({ checks: ['echo ok'] })).toBe(true)
  })

  test('runMatrixChecks exige que TODOS los checks del test pasen', async () => {
    const result = await runMatrixChecks({
      automated_tests: [{
        name: 'AT-ONE-TC',
        checks: ['node -e "process.exit(0)"', 'node -e "process.exit(1)"'],
      }],
    })

    expect(result.ranAny).toBe(true)
    expect(result.failed).toBe(1)
    expect(result.failedTests.map(t => t.name)).toEqual(['AT-ONE-TC'])
  })

  test('no ejecuta un check inválido y lo identifica como tal', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'matrix-preflight-'))
    const marker = join(dir, 'marker.txt')
    try {
      const cmd = `node -e "require('fs').writeFileSync(${JSON.stringify(marker)}, 'x'); gate(1, 2, 3, 4)"`
      const result = await runMatrixChecks({
        automated_tests: [{ name: 'AT-BAD', checks: [cmd] }],
      }, dir)

      expect(result.failed).toBe(1)
      expect(result.errors.join(' ')).toContain('check inválido')
      expect(result.failedTests[0].error).toContain('gate()')
      expect(result.issues[0]).toMatchObject({
        check: 'AT-BAD',
        command: cmd,
        line: 1,
        error: expect.stringContaining('gate()'),
      })
      expect(result.results[0]).toMatchObject({ check: 'AT-BAD', status: 'check_defect' })
      expect(() => readFileSync(marker, 'utf8')).toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('expone causa legible y marca un check sin salida', async () => {
    const noisy = await runMatrixChecks({
      automated_tests: [{
        name: 'AT-NOISY',
        check: `node -e "console.log('expected 1 got 2'); process.exit(1)"`,
      }],
    })
    expect(noisy.failed).toBe(1)
    expect(noisy.errors.join(' ')).toContain('expected 1 got 2')
    expect(noisy.failedTests[0].error).toContain('expected 1 got 2')

    const silent = await runMatrixChecks({
      automated_tests: [{ name: 'AT-SILENT', check: 'node -e "process.exit(1)"' }],
    })
    expect(silent.failed).toBe(1)
    expect(silent.errors.join(' ')).toContain('sin salida')
    expect(silent.failedTests[0].error).toContain('sin salida')
  })

  test('CLI-9: error de instrumento SQLSTATE se clasifica check_defect y fast-fail salta repetidos', async () => {
    const cmd = `node -e "console.error('ERROR: 42846 cannot cast json to jsonb'); process.exit(1)"`
    const matrix = {
      automated_tests: Array.from({ length: 6 }, (_, i) => ({
        name: `AT-SQL-${i}`,
        type: 'live-db',
        checks: [cmd],
      })),
    }
    const result = await runMatrixChecks(matrix)
    expect(result.checkDefects).toBe(1)
    expect(result.failed).toBe(1)
    expect(result.results.filter(r => r.status === 'check_defect')).toHaveLength(1)
    expect(result.results.filter(r => r.status === 'not_run').length).toBeGreaterThan(0)
    expect(result.failureKind).toBe('check_defect')
  })

  test('auth_failed no se degrada a environment_blocked genérico', async () => {
    const result = await runMatrixChecks({
      automated_tests: [{
        name: 'AT-AUTH',
        check: `node -e "console.error('401 Unauthorized: token has expired'); process.exit(1)"`,
      }],
    })
    expect(result.failed).toBe(1)
    expect(result.environmentBlocked).toBe(true)
    expect(result.failureKind).toBe('auth_failed')
    expect(result.errors.join(' ')).toContain('auth_failed')
  })

  test('la evidencia QA del mismo gate se consume sin relanzar', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'matrix-qa-evidence-'))
    try {
      const matrix = {
        automated_tests: [{
          name: 'AT-QA',
          check: `node -e "require('fs').writeFileSync('ran.txt','x')"`,
        }],
      }
      const result = await runMatrixChecks(matrix, dir, {
        evidence: new Map([['AT-QA', { check: 'AT-QA', status: 'passed', checks: [] }]]),
        gateRunId: 'tests:1',
        requireEvidenceRunId: 'tests:1',
      })
      expect(result.failed).toBe(0)
      expect(result.results[0].reused_from).toBe('qa')
      expect(() => readFileSync(join(dir, 'ran.txt'), 'utf8')).toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('H5: ledgerSkips reutiliza un check verde sin ejecutarlo', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'matrix-resume-'))
    try {
      const matrix = {
        automated_tests: [{
          name: 'AT-RESUME',
          check: `node -e "require('fs').writeFileSync('ran.txt','x')"`,
        }],
      }
      const result = await runMatrixChecks(matrix, dir, { ledgerSkips: ['AT-RESUME'] })
      expect(result.failed).toBe(0)
      expect(result.results[0].reused).toBe(true)
      expect(() => readFileSync(join(dir, 'ran.txt'), 'utf8')).toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('H6: un check mutante sin cleanup es check_defect y no se ejecuta', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'matrix-mutates-'))
    try {
      const matrix = {
        automated_tests: [{
          name: 'AT-MUT',
          mutates: true,
          check: `node -e "require('fs').writeFileSync('ran.txt','x')"`,
        }],
      }
      const result = await runMatrixChecks(matrix, dir)
      expect(result.failed).toBe(1)
      expect(result.results[0].status).toBe('check_defect')
      expect(() => readFileSync(join(dir, 'ran.txt'), 'utf8')).toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('test_result sin suite se difiere en QA y es defecto en Gate 2', async () => {
    const matrix = {
      automated_tests: [{
        name: 'AT-DEFER',
        checks: [{ type: 'test_result', test_result: 'AT-DEFER' }],
      }],
    }
    const deferred = await runMatrixChecks(matrix, process.cwd(), { deferSuiteChecks: true })
    expect(deferred.checkDefects).toBe(0)
    expect(deferred.deferredCount).toBe(1)
    expect(deferred.results[0]).toMatchObject({ check: 'AT-DEFER', status: 'not_run', deferred: true })

    const strict = await runMatrixChecks(matrix, process.cwd())
    expect(strict.checkDefects).toBe(1)
    expect(strict.results[0].status).toBe('check_defect')
  })

  test('test_result consume la suite y no relanza comando', async () => {
    const result = await runMatrixChecks({
      automated_tests: [{
        name: 'AT-SUITE',
        checks: [{ type: 'test_result', test_result: 'AT-SUITE' }],
      }],
    }, process.cwd(), {
      suiteResults: new Map([['AT-SUITE', { name: 'AT-SUITE', status: 'passed' }]]),
    })
    expect(result.failed).toBe(0)
    expect(result.results[0].checks[0]).toMatchObject({ status: 'passed', suite_result: 'AT-SUITE' })
  })

  test('H7: un comando idéntico se ejecuta una sola vez en la matriz', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'matrix-dedupe-'))
    const marker = join(dir, 'runs.txt')
    try {
      const cmd = `node -e "require('fs').appendFileSync('runs.txt','x')"`
      const result = await runMatrixChecks({
        automated_tests: [
          { name: 'AT-ONE', check: cmd },
          { name: 'AT-TWO', check: cmd },
        ],
      }, dir)
      expect(result.failed).toBe(0)
      expect(readFileSync(join(dir, 'runs.txt'), 'utf8')).toBe('x')
      expect(result.results.find(r => r.check === 'AT-TWO').checks[0].reused).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('expected incumplido es defecto de check, no fallo del producto', async () => {
    const result = await runMatrixChecks({
      automated_tests: [{
        name: 'AT-EXPECTED',
        artifact: 'src/a.js',
        checks: [{
          command: `node -e "console.log('ok')"`,
          expected: { stdout_contains: 'ready' },
        }],
      }],
    })
    expect(result.failed).toBe(1)
    expect(result.checkDefects).toBe(1)
    expect(result.failureKind).toBe('check_defect')
    expect(result.failedTests[0].kind).toBe('check_defect')
    expect(result.results[0].status).toBe('check_defect')
  })

  test('cleanup se ejecuta y exclusive queda registrado', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'matrix-cleanup-'))
    const marker = join(dir, 'marker.txt')
    try {
      const result = await runMatrixChecks({
        automated_tests: [{
          name: 'AT-CLEAN',
          artifact: 'src/a.js',
          exclusive: true,
          checks: [{
            command: `node -e "require('fs').writeFileSync('marker.txt', 'x')"`,
            cleanup: `node -e "require('fs').unlinkSync('marker.txt')"`,
          }],
        }],
      }, dir)
      expect(result.failed).toBe(0)
      expect(result.results[0].status).toBe('passed')
      expect(result.results[0].exclusive.length).toBe(1)
      expect(() => readFileSync(marker, 'utf8')).toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('F-01: cleanup de test no corre entre action y verify y corre una sola vez', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'matrix-test-cleanup-'))
    const marker = join(dir, 'marker.txt')
    try {
      const result = await runMatrixChecks({
        automated_tests: [{
          name: 'AT-TEST-CLEANUP',
          artifact: 'src/a.js',
          cleanup: `node -e "require('fs').unlinkSync('marker.txt')"`,
          checks: [
            { kind: 'action', command: `node -e "require('fs').writeFileSync('marker.txt','x')"` },
            { kind: 'verify', read_only: true, command: `node -e "if(!require('fs').existsSync('marker.txt'))process.exit(9)"` },
          ],
        }],
      }, dir)
      expect(result.failed).toBe(0)
      expect(result.results[0].status).toBe('passed')
      expect(existsSync(marker)).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('F-01: cleanup de test en check singular corre una sola vez', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'matrix-single-cleanup-'))
    const marker = join(dir, 'marker.txt')
    try {
      const result = await runMatrixChecks({
        automated_tests: [{
          name: 'AT-SINGLE-CLEANUP',
          artifact: 'src/a.js',
          check: `node -e "require('fs').writeFileSync('marker.txt','x')"`,
          cleanup: `node -e "require('fs').unlinkSync('marker.txt')"`,
        }],
      }, dir)
      expect(result.failed).toBe(0)
      expect(result.results[0].status).toBe('passed')
      expect(existsSync(marker)).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('cleanup fallido es defecto de check', async () => {
    const result = await runMatrixChecks({
      automated_tests: [{
        name: 'AT-CLEAN-BAD',
        artifact: 'src/a.js',
        checks: [{
          command: `node -e "process.exit(0)"`,
          cleanup: `node -e "process.exit(3)"`,
        }],
      }],
    })
    expect(result.checkDefects).toBe(1)
    expect(result.failureKind).toBe('check_defect')
  })

  test('summarizeCheckOutput usa expected/actual si el check emite JSON', () => {
    expect(summarizeCheckOutput('{"expected":1,"actual":2}')).toBe('esperado=1 obtenido=2')
    expect(summarizeCheckOutput('')).toBe('')
  })

  test('precondición no cumplida → not_run y el check no se ejecuta', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'matrix-notrun-'))
    const marker = join(dir, 'marker.txt')
    try {
      const cmd = `node -e "require('fs').writeFileSync(${JSON.stringify(marker)}, 'x')"`
      const result = await runMatrixChecks({
        automated_tests: [{
          name: 'AT-PRE',
          precondition: 'node -e "process.exit(1)"',
          check: cmd,
        }],
      }, dir)
      expect(result.failed).toBe(0)
      expect(result.notRun).toHaveLength(1)
      expect(result.notRun[0].name).toBe('AT-PRE')
      expect(result.notRun[0].reason).toContain('precondición')
      expect(() => readFileSync(marker, 'utf8')).toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('exit 79 / JSON check_defect clasifica defecto de instrumento', async () => {
    const byExit = await runMatrixChecks({
      automated_tests: [{
        name: 'AT-79',
        check: `node -e "console.log(JSON.stringify({harness:'check_defect',error:'SQL inválido de fixture'}));process.exit(79)"`,
      }],
    }, process.cwd())
    expect(byExit.results[0]).toMatchObject({ check: 'AT-79', status: 'check_defect' })
    expect(byExit.failedTests[0].kind).toBe('check_defect')
    expect(byExit.checkDefects).toBe(1)

    const byJson = await runMatrixChecks({
      automated_tests: [{
        name: 'AT-JSON-DEFECT',
        check: `node -e "console.log(JSON.stringify({harness:'check_defect',reason:'script roto'}))"`,
      }],
    }, process.cwd())
    expect(byJson.results[0]).toMatchObject({ check: 'AT-JSON-DEFECT', status: 'check_defect' })
    expect(byJson.checkDefects).toBe(1)
  })

  test('exit 78 declara not_run sin contarlo como fallo', async () => {
    const result = await runMatrixChecks({
      automated_tests: [{
        name: 'AT-78',
        check: `node -e "console.log(JSON.stringify({harness:'not_run',reason:'ya instalado'}));process.exit(78)"`,
      }],
    })
    expect(result.failed).toBe(0)
    expect(result.notRun).toHaveLength(1)
    expect(result.notRun[0].reason).toBe('ya instalado')
    expect(result.results[0]).toMatchObject({ check: 'AT-78', status: 'not_run', reason: 'ya instalado' })
  })

  test('precondición cumplida ejecuta el check normal', async () => {
    const result = await runMatrixChecks({
      automated_tests: [{
        name: 'AT-PRE-OK',
        precondition: 'node -e "process.exit(0)"',
        check: 'node -e "process.exit(0)"',
      }],
    })
    expect(result.notRun).toEqual([])
    expect(result.failed).toBe(0)
  })

  test('consume evidencia QA solo del mismo gate_run_id', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'matrix-gate-evidence-'))
    const marker = join(dir, 'ran.txt')
    const matrix = {
      automated_tests: [{
        name: 'AT-QA',
        check: `node -e "require('fs').writeFileSync('ran.txt','x')"`,
      }],
    }
    const evidence = new Map([['AT-QA', { check: 'AT-QA', status: 'passed', checks: [] }]])
    try {
      const sameGate = await runMatrixChecks(matrix, dir, {
        evidence,
        gateRunId: 'tests:1',
        requireEvidenceRunId: 'tests:1',
      })
      expect(sameGate.results[0].reused_from).toBe('qa')
      expect(sameGate.plan.summary).toMatchObject({ run: 0, derived: 1 })
      expect(() => readFileSync(marker, 'utf8')).toThrow()

      const otherGate = await runMatrixChecks(matrix, dir, {
        evidence,
        gateRunId: 'tests:2',
        requireEvidenceRunId: 'tests:1',
      })
      expect(otherGate.results[0].reused).toBeUndefined()
      expect(otherGate.plan.summary).toMatchObject({ run: 1, derived: 0 })
      expect(readFileSync(marker, 'utf8')).toBe('x')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('estima el costo con p95 histórico y cuenta lo desconocido', () => {
    const cost = estimateMatrixCost({
      automated_tests: [
        { name: 'AT-1', check: 'node -e a' },
        { name: 'AT-2', type: 'live-api', check: 'curl /x' },
        { name: 'AT-3', mutates: true, check: 'node -e b', cleanup: 'node -e c' },
      ],
      manual_tests: [],
    }, {
      history: { 'node -e a': [{ duration_ms: 100 }, { duration_ms: 300 }] },
      execution: {},
    })
    expect(cost).toMatchObject({ checks: 3, known_ms: 300, unknown: 2, live: 1, mutating: 1 })
    const text = formatMatrixCost(cost)
    expect(text).toContain('300 ms')
    expect(text).toContain('2 sin historial')
    expect(text).toContain('1 live')
    expect(text).toContain('1 mutating')
    expect(formatMatrixCost(estimateMatrixCost({}))).toBe('sin checks')
  })

  test('parallel_readonly ejecuta checks read-only en paralelo', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'matrix-parallel-'))
    try {
      const cmd = (label) => `node -e "const fs=require('fs');` +
        `fs.appendFileSync('events.txt','start ${label}\\n');` +
        `setTimeout(() => { fs.appendFileSync('events.txt','end ${label}\\n'); process.exit(0) }, 1200)"`
      const result = await runMatrixChecks({
        automated_tests: [
          { name: 'AT-P1', check: cmd('A') },
          { name: 'AT-P2', check: cmd('B') },
        ],
      }, dir, {
        execution: { parallel_readonly: true, readonly_concurrency: 2 },
      })
      expect(result.failed).toBe(0)
      const events = readFileSync(join(dir, 'events.txt'), 'utf8').trim().split('\n')
      expect(events.indexOf('start B')).toBeLessThan(events.indexOf('end A'))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('live/mutating no se deduplican a ciegas', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'matrix-live-dedupe-'))
    try {
      const cmd = `node -e "require('fs').appendFileSync('runs.txt','x')"`
      const result = await runMatrixChecks({
        automated_tests: [
          { name: 'AT-LIVE-1', type: 'live-api', check: cmd },
          { name: 'AT-LIVE-2', type: 'live-api', check: cmd },
        ],
      }, dir)
      expect(result.failed).toBe(0)
      expect(readFileSync(join(dir, 'runs.txt'), 'utf8')).toBe('xx')
      expect(result.results.every(item => item.checks.every(check => check.reused !== true))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('recordHistory alimenta el p95 del próximo gate', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'matrix-history-'))
    try {
      const command = 'node -e "process.exit(0)"'
      await runMatrixChecks({
        automated_tests: [{ name: 'AT-HISTORY', check: command }],
      }, dir, { recordHistory: true })
      const samples = await readTimeoutSamples(dir)
      expect(samples[command]).toHaveLength(1)
      expect(samples[command][0].status).toBe('passed')
      expect(samples[command][0].duration_ms).toBeGreaterThan(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('check_budget_ms acota el timeout de un check sin timeout declarado', async () => {
    const result = await runMatrixChecks({
      automated_tests: [{
        name: 'AT-BUDGET-TIMEOUT',
        check: 'node -e "setTimeout(() => process.exit(0), 2000)"',
      }],
    }, process.cwd(), {
      execution: { check_budget_ms: 100 },
    })
    expect(result.failed).toBe(1)
    expect(result.results[0].status).toBe('failed')
    expect(result.results[0].checks[0].error).toMatch(/timeout|timed out|abort/i)
  })

  test('un check largo no mata el bloque si aún hay presupuesto', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'matrix-long-check-'))
    const marker = join(dir, 'after.txt')
    try {
      const result = await runMatrixChecks({
        automated_tests: [
          {
            name: 'AT-LONG',
            timeout_ms: 100,
            check: 'node -e "setTimeout(() => process.exit(0), 2000)"',
          },
          {
            name: 'AT-AFTER',
            check: `node -e "require('fs').writeFileSync('${marker.replace(/\\/g, '/')}', 'x')"`,
          },
        ],
      }, process.cwd(), {
        execution: { block_budget_ms: 5000 },
      })
      expect(result.results.find(item => item.check === 'AT-LONG').status).toBe('failed')
      expect(result.results.find(item => item.check === 'AT-AFTER').status).toBe('passed')
      expect(readFileSync(marker, 'utf8')).toBe('x')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('un bloque agotado deja budget_exceeded y no ejecuta el resto de ese bloque', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'matrix-budget-'))
    const marker = join(dir, 'second.txt')
    try {
      const result = await runMatrixChecks({
        automated_tests: [
          {
            name: 'AT-SLOW',
            check: 'node -e "setTimeout(() => process.exit(0), 120)"',
          },
          {
            name: 'AT-SECOND',
            check: `node -e "require('fs').writeFileSync(${JSON.stringify(marker)}, 'x')"`,
          },
        ],
      }, dir, {
        execution: { block_budget_ms: 50 },
      })

      expect(result.failed).toBe(0)
      expect(result.budget_exceeded).toBe(true)
      expect(result.notRun).toEqual([
        expect.objectContaining({ name: 'AT-SECOND', kind: 'budget_exceeded' }),
      ])
      expect(result.results.find(item => item.check === 'AT-SECOND')).toMatchObject({
        status: 'budget_exceeded',
        budget_exceeded: true,
      })
      expect(() => readFileSync(marker, 'utf8')).toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('1 suite + checks no cubiertos: solo corre el check extra', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'matrix-suite-plus-'))
    const marker = join(dir, 'extra.txt')
    try {
      const result = await runMatrixChecks({
        automated_tests: [
          { name: 'AT-1', artifact: 'src/a.js', check: 'npx playwright test progress/P-1/playwright -g "AT-1"' },
          {
            name: 'AT-EXTRA', artifact: 'src/a.js',
            check: `node -e "require('fs').writeFileSync('${marker.replace(/\\/g, '/')}', 'x')"`,
          },
        ],
      }, dir, {
        suiteResults: new Map([['AT-1', { name: 'AT-1', status: 'passed' }]]),
        suiteInfo: { runner: 'playwright', target: 'progress/P-1/playwright', selector: null },
      })
      expect(result.failed).toBe(0)
      expect(result.plan.summary).toMatchObject({ run: 1, derived: 1, suite: 1 })
      expect(result.results.find(item => item.check === 'AT-1').checks[0].reused_from).toBe('suite')
      expect(result.results.find(item => item.check === 'AT-EXTRA').checks[0].reused).toBeUndefined()
      expect(readFileSync(marker, 'utf8')).toBe('x')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('si la suite cubre todo, no se ejecuta ningún check extra', async () => {
    const result = await runMatrixChecks({
      automated_tests: [
        { name: 'AT-1', artifact: 'src/a.js', check: 'npx playwright test progress/P-1/playwright -g "AT-1"' },
        { name: 'AT-2', artifact: 'src/a.js', check: 'npx playwright test progress/P-1/playwright -g "AT-2"' },
      ],
    }, process.cwd(), {
      suiteResults: new Map([
        ['AT-1', { name: 'AT-1', status: 'passed' }],
        ['AT-2', { name: 'AT-2', status: 'passed' }],
      ]),
      suiteInfo: { runner: 'playwright', target: 'progress/P-1/playwright', selector: null },
    })
    expect(result.failed).toBe(0)
    expect(result.plan.summary).toMatchObject({ run: 0, derived: 2, suite: 1 })
    expect(result.results.every(item => item.checks.every(check => check.reused_from === 'suite'))).toBe(true)
  })

  test('un check -g se reutiliza si la suite ya pas? el mismo test', async () => {
    const result = await runMatrixChecks({
      automated_tests: [{
        name: 'AT-1',
        artifact: 'src/a.js',
        check: 'npx playwright test progress/P-1/playwright -g "AT-1"',
      }],
    }, process.cwd(), {
      suiteResults: new Map([['AT-1', { name: 'AT-1', status: 'passed' }]]),
      suiteInfo: { runner: 'playwright', target: 'progress/P-1/playwright', selector: null },
    })
    expect(result.failed).toBe(0)
    expect(result.results[0].checks[0].reused).toBe(true)
    expect(result.results[0].checks[0].reused_from).toBe('suite')
  })
})
