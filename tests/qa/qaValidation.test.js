import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  validateQaChecks,
  qaValidationIsCurrent,
  qaValidationPath,
  instrumentSuspectCommands,
  probeSuspectCommands,
  probeSuspectNotice,
} from '../../src/qa/qaValidation.js'
import { readExecutions, appendExecution } from '../../src/qa/executionLedger.js'

function makeDir() {
  const dir = mkdtempSync(join(tmpdir(), 'harness-qa-validation-'))
  mkdirSync(join(dir, 'progress', 'P-1'), { recursive: true })
  return dir
}

describe('etapa de validación QA', () => {
  test('expected incumplido queda como check_defect y se persiste', async () => {
    const dir = makeDir()
    try {
      const matrix = {
        feature: 'P-1',
        automated_tests: [{
          name: 'AT-1', artifact: 'src/a.js',
          checks: [{ command: `node -e "console.log('ok')"`, expected: { stdout_contains: 'ready' } }],
        }],
        manual_tests: [],
      }
      const result = await validateQaChecks(matrix, dir, { featureId: 'P-1', gateRunId: 'tests:qa:1' })
      expect(result.check_defects).toBe(1)
      expect(result.product_pending).toBe(0)
      expect(existsSync(qaValidationPath('P-1', dir))).toBe(true)
      const artifact = JSON.parse(readFileSync(qaValidationPath('P-1', dir), 'utf8'))
      expect(artifact.check_defects).toBe(1)
      expect(artifact.matrix_hash).toBeTruthy()
      expect(artifact.gate_run_id).toBe('tests:qa:1')
      expect(artifact.check_evidence['AT-1']).toMatchObject({ status: 'check_defect' })
      expect(artifact.plan.summary).toMatchObject({ run: 1, derived: 0 })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('un fallo normal del producto no es defecto de check', async () => {
    const dir = makeDir()
    try {
      const matrix = {
        feature: 'P-1',
        automated_tests: [{
          name: 'AT-1', artifact: 'src/a.js',
          checks: [{ command: `node -e "process.exit(1)"` }],
        }],
        manual_tests: [],
      }
      const result = await validateQaChecks(matrix, dir, { featureId: 'P-1' })
      expect(result.check_defects).toBe(0)
      expect(result.product_pending).toBe(1)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('antes de implementar, un fallo es instrumento sospechoso, no producto', async () => {
    const dir = makeDir()
    try {
      const matrix = {
        feature: 'P-1',
        automated_tests: [{
          name: 'AT-1', artifact: 'src/a.js',
          checks: [{ command: `node -e "process.exit(1)"` }],
        }],
        manual_tests: [],
      }
      const result = await validateQaChecks(matrix, dir, {
        featureId: 'P-1',
        preImplementation: true,
      })
      expect(result.check_defects).toBe(0)
      expect(result.product_pending).toBe(0)
      expect(result.instrument_suspect).toBe(1)
      expect(result.issues.some(issue => issue.kind === 'instrument_suspect')).toBe(true)
      expect(instrumentSuspectCommands(result)).toContain(`node -e "process.exit(1)"`)
      const artifact = JSON.parse(readFileSync(qaValidationPath('P-1', dir), 'utf8'))
      expect(artifact.pre_implementation).toBe(true)
      expect(artifact.instrument_suspect).toBe(1)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('budget_exceeded queda como estado explícito en la evidencia QA', async () => {
    const dir = makeDir()
    try {
      const matrix = {
        feature: 'P-1',
        automated_tests: [
          { name: 'AT-SLOW', artifact: 'src/a.js', check: 'node -e "setTimeout(() => process.exit(0), 120)"' },
          { name: 'AT-SKIP', artifact: 'src/a.js', check: 'node -e "process.exit(0)"' },
        ],
        manual_tests: [],
      }
      const result = await validateQaChecks(matrix, dir, {
        featureId: 'P-1',
        execution: { block_budget_ms: 50 },
      })
      expect(result.budget_exceeded).toBe(true)
      expect(result.check_evidence['AT-SKIP'].status).toBe('budget_exceeded')
      expect(result.results.find(item => item.check === 'AT-SKIP').status).toBe('budget_exceeded')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('un test_result sin suite se difiere y no contamina la evidencia QA', async () => {
    const dir = makeDir()
    try {
      const matrix = {
        feature: 'P-1',
        automated_tests: [{
          name: 'AT-SUITE',
          artifact: 'src/a.js',
          checks: [{ type: 'test_result', test_result: 'AT-SUITE' }],
        }],
        manual_tests: [],
      }
      const result = await validateQaChecks(matrix, dir, { featureId: 'P-1' })
      expect(result.check_defects).toBe(0)
      expect(result.deferred_count).toBe(1)
      expect(result.check_evidence['AT-SUITE']).toBeUndefined()
      const artifact = JSON.parse(readFileSync(qaValidationPath('P-1', dir), 'utf8'))
      expect(artifact.deferred_count).toBe(1)
      expect(artifact.check_evidence['AT-SUITE']).toBeUndefined()
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('modo --check es estático: no ejecuta ni escribe', async () => {
    const dir = makeDir()
    try {
      const marker = join(dir, 'ejecutado.txt')
      const matrix = {
        feature: 'P-1',
        automated_tests: [{
          name: 'AT-1', artifact: 'src/a.js',
          check: `node -e "require('fs').writeFileSync('${marker.replace(/\\/g, '/')}','x')"`,
        }],
        manual_tests: [],
      }
      const result = await validateQaChecks(matrix, dir, { featureId: 'P-1', write: false, execute: false })
      expect(result.static).toBe(true)
      expect(result.written).toBe(false)
      expect(existsSync(marker)).toBe(false)
      expect(existsSync(qaValidationPath('P-1', dir))).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('preflight estático detecta expected y cleanup inválidos', async () => {
    const dir = makeDir()
    try {
      const matrix = {
        feature: 'P-1',
        automated_tests: [{
          name: 'AT-1', artifact: 'src/a.js',
          checks: [{
            command: `node -e "process.exit(0)"`,
            expected: { stdout_regex: '[' },
            cleanup: `bash -c "if"`,
          }],
        }],
        manual_tests: [],
      }
      const result = await validateQaChecks(matrix, dir, { featureId: 'P-1', execute: false })
      expect(result.check_defects).toBeGreaterThan(0)
      expect(result.issues.map(i => i.error).join(' ')).toMatch(/expected inválido|cleanup inválido/)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('la validación es vigente solo si la matriz no cambió', async () => {
    const dir = makeDir()
    try {
      const matrix = {
        feature: 'P-1',
        automated_tests: [{ name: 'AT-1', artifact: 'src/a.js', check: `node -e "process.exit(0)"` }],
        manual_tests: [],
      }
      await validateQaChecks(matrix, dir, { featureId: 'P-1' })
      expect(await qaValidationIsCurrent('P-1', matrix, dir)).toBe(true)
      expect(await qaValidationIsCurrent('P-1', { ...matrix, automated_tests: [] }, dir)).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('reutiliza checks certificados y --force vuelve a ejecutar', async () => {
    const dir = makeDir()
    try {
      const marker = join(dir, 'runs.txt')
      const command = `node -e "require('fs').appendFileSync('${marker.replace(/\\/g, '/')}','x')"`
      const matrix = {
        feature: 'P-1',
        automated_tests: [{ name: 'AT-1', artifact: 'src/a.js', check: command }],
        manual_tests: [],
      }
      mkdirSync(join(dir, 'src'), { recursive: true })
      writeFileSync(join(dir, 'src', 'a.js'), 'export const a = 1\n')
      writeFileSync(join(dir, 'progress', 'P-1', 'impl.json'), JSON.stringify({
        feature: 'P-1', files_modified: ['src/a.js'], tests_run: [],
      }))

      const first = await validateQaChecks(matrix, dir, { featureId: 'P-1' })
      expect(first.check_defects).toBe(0)
      expect(readFileSync(marker, 'utf8')).toHaveLength(1)
      expect(await readExecutions('P-1', dir)).toHaveLength(1)

      const second = await validateQaChecks(matrix, dir, { featureId: 'P-1' })
      expect(second.results[0].reused).toBe(true)
      expect(readFileSync(marker, 'utf8')).toHaveLength(1)
      expect(await readExecutions('P-1', dir)).toHaveLength(1)

      await validateQaChecks(matrix, dir, { featureId: 'P-1', force: true })
      expect(readFileSync(marker, 'utf8')).toHaveLength(2)
      expect(await readExecutions('P-1', dir)).toHaveLength(2)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('Gate 2 produce evidencia fresca; qa-validate posterior la reutiliza', async () => {
    const dir = makeDir()
    try {
      const marker = join(dir, 'runs.txt')
      const command = `node -e "require('fs').appendFileSync('${marker.replace(/\\/g, '/')}','x')"`
      const matrix = {
        feature: 'P-1',
        automated_tests: [{ name: 'AT-1', artifact: 'src/a.js', check: command }],
        manual_tests: [],
      }
      mkdirSync(join(dir, 'src'), { recursive: true })
      writeFileSync(join(dir, 'src', 'a.js'), 'export const a = 1\n')
      writeFileSync(join(dir, 'progress', 'P-1', 'impl.json'), JSON.stringify({
        feature: 'P-1', files_modified: ['src/a.js'], tests_run: [],
      }))

      // Etapa QA del gate: evidencia fresca, con su gate_run_id.
      const gate = await validateQaChecks(matrix, dir, {
        featureId: 'P-1', gateRunId: 'tests:gate:1', reuse: false, force: true,
      })
      expect(gate.gate_run_id).toBe('tests:gate:1')
      expect(readFileSync(marker, 'utf8')).toHaveLength(1)

      // qa-validate posterior: mismo hash, reutiliza la evidencia certificada.
      const after = await validateQaChecks(matrix, dir, {
        featureId: 'P-1', gateRunId: 'qa:later:2', reuse: true,
      })
      expect(after.results[0].reused).toBe(true)
      expect(readFileSync(marker, 'utf8')).toHaveLength(1)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('qa-validate --probe', () => {
  test('solo ejecuta checks read-only y deja evidencia en execution.jsonl', async () => {
    const dir = makeDir()
    try {
      const matrix = {
        feature: 'P-1',
        automated_tests: [
          {
            name: 'AT-READ',
            description: 'read-only check',
            steps: '',
            expected: {},
            artifact: 'src/a.js',
            covers: ['R1.1'],
            check: `node -e "process.exit(0)"`,
            read_only: true,
          },
          {
            name: 'AT-MUT',
            description: 'mutating check',
            steps: '',
            expected: {},
            artifact: 'src/a.js',
            covers: ['R1.1'],
            check: `node -e "require('fs').writeFileSync('mutated.txt','1')"`,
            mutates: true,
          },
        ],
        manual_tests: [],
      }

      const result = await validateQaChecks(matrix, dir, { featureId: 'P-1', probe: true })

      expect(result.probe).toBe(true)
      expect(result.check_count).toBe(1)
      expect(result.probe_skipped).toBe(1)
      expect(result.results).toHaveLength(1)
      expect(result.results[0].check).toBe('AT-READ')
      expect(result.instrument_suspect).toBe(0)

      expect(existsSync(qaValidationPath('P-1', dir))).toBe(false)
      expect(existsSync(join(dir, 'progress', 'P-1', 'probe_validation.json'))).toBe(false)
      expect(existsSync(join(dir, 'mutated.txt'))).toBe(false)

      const entries = await readExecutions('P-1', dir)
      expect(entries).toHaveLength(1)
      expect(entries[0]).toMatchObject({
        test: 'AT-READ',
        phase: 'pre-impl',
        certifiable: false,
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('un fallo read-only se clasifica como instrumento, no como producto', async () => {
    const dir = makeDir()
    try {
      const matrix = {
        feature: 'P-1',
        automated_tests: [{
          name: 'AT-BAD',
          description: 'bad pattern',
          steps: '',
          expected: {},
          artifact: 'src/a.js',
          covers: ['R1.1'],
          check: `node -e "process.exit(1)"`,
          read_only: true,
        }],
        manual_tests: [],
      }
      const result = await validateQaChecks(matrix, dir, { featureId: 'P-1', probe: true })
      expect(result.instrument_suspect).toBe(1)
      expect(result.product_pending).toBe(0)
      expect(result.issues.some(issue => issue.kind === 'instrument_suspect')).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('CLI-9: probeSuspectCommands ignora not_run y probeSuspectNotice no contradice el resultado actual', async () => {
    const dir = makeDir()
    try {
      await appendExecution('P-1', { phase: 'pre-impl', certifiable: false, status: 'failed', command: 'cmd-fail' }, dir)
      await appendExecution('P-1', { phase: 'pre-impl', certifiable: false, status: 'not_run', command: 'cmd-notrun' }, dir)
      expect(await probeSuspectCommands('P-1', dir)).toEqual(['cmd-fail'])

      const ok = probeSuspectNotice({
        commands: ['cmd-fail'],
        artifact: { check_defects: 0, product_pending: 0 },
      })
      expect(ok.tone).toBe('info')
      expect(ok.text).toContain('no reporta defectos')
      expect(ok.text).not.toContain('se clasifican según')

      const warn = probeSuspectNotice({
        commands: ['cmd-fail'],
        artifact: { check_defects: 1, product_pending: 2 },
      })
      expect(warn.tone).toBe('warn')
      expect(warn.text).toContain('1 check_defect(s)')
      expect(warn.text).toContain('2 product_pending')
      expect(probeSuspectNotice({ commands: [], artifact: {} })).toBeNull()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
