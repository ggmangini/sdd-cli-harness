import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { validateQaChecks } from '../../src/qa/qaValidation.js'
import { runMatrixChecks } from '../../src/qa/matrixChecks.js'

function makeDir() {
  const dir = mkdtempSync(join(tmpdir(), 'harness-execution-flow-'))
  mkdirSync(join(dir, 'progress', 'P-1'), { recursive: true })
  mkdirSync(join(dir, 'src'), { recursive: true })
  return dir
}

describe('flujo único QA → Gate 2', () => {
  test('QA ejecuta una vez; Gate 2 consume la misma evidencia y no relanza', async () => {
    const dir = makeDir()
    try {
      const marker = join(dir, 'runs.txt')
      const command = (label) => `node -e "require('fs').appendFileSync('${marker.replace(/\\/g, '/')}','${label}')"`
      const matrix = {
        feature: 'P-1',
        automated_tests: [
          { name: 'AT-1', artifact: 'src/a.js', check: command('1') },
          { name: 'AT-2', artifact: 'src/a.js', check: command('2') },
        ],
        manual_tests: [],
      }
      writeFileSync(join(dir, 'src', 'a.js'), 'export const a = 1\n')
      writeFileSync(join(dir, 'progress', 'P-1', 'impl.json'), JSON.stringify({
        feature: 'P-1', files_modified: ['src/a.js'], tests_run: [],
      }))

      const gateRunId = 'tests:flow:1'
      const qa = await validateQaChecks(matrix, dir, {
        featureId: 'P-1', gateRunId, reuse: false, force: true,
      })
      expect(qa.gate_run_id).toBe(gateRunId)
      expect(readFileSync(marker, 'utf8')).toHaveLength(2)
      expect(Object.keys(qa.check_evidence).sort()).toEqual(['AT-1', 'AT-2'])

      const gate2 = await runMatrixChecks(matrix, dir, {
        evidence: new Map(Object.entries(qa.check_evidence)),
        gateRunId,
        requireEvidenceRunId: gateRunId,
      })
      expect(gate2.failed).toBe(0)
      expect(gate2.results.every(item => item.reused_from === 'qa')).toBe(true)
      expect(gate2.plan.summary).toMatchObject({ run: 0, derived: 2 })
      expect(readFileSync(marker, 'utf8')).toHaveLength(2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('cambiar código invalida el reuso y vuelve a ejecutar', async () => {
    const dir = makeDir()
    try {
      const marker = join(dir, 'runs.txt')
      const command = `node -e "require('fs').appendFileSync('${marker.replace(/\\/g, '/')}','x')"`
      const matrix = {
        feature: 'P-1',
        automated_tests: [{ name: 'AT-1', artifact: 'src/a.js', check: command }],
        manual_tests: [],
      }
      writeFileSync(join(dir, 'src', 'a.js'), 'v1\n')
      writeFileSync(join(dir, 'progress', 'P-1', 'impl.json'), JSON.stringify({
        feature: 'P-1', files_modified: ['src/a.js'], tests_run: [],
      }))

      await validateQaChecks(matrix, dir, { featureId: 'P-1', gateRunId: 'g1', reuse: false, force: true })
      expect(readFileSync(marker, 'utf8')).toHaveLength(1)

      writeFileSync(join(dir, 'src', 'a.js'), 'v2\n')
      const afterChange = await validateQaChecks(matrix, dir, {
        featureId: 'P-1', gateRunId: 'g2', reuse: true,
      })
      expect(afterChange.results[0].reused).toBeUndefined()
      expect(readFileSync(marker, 'utf8')).toHaveLength(2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
