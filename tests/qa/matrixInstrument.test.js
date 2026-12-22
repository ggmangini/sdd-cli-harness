import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { runMatrixChecks } from '../../src/qa/matrixChecks.js'

describe('matrix checks — instrumento vs producto', () => {
  test('un comando que falló pre-implementación se trata como check_defect', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'harness-matrix-instrument-'))
    try {
      const command = `node -e "process.exit(1)"`
      const matrix = {
        feature: 'P-1',
        automated_tests: [{
          name: 'AT-INSTRUMENT', artifact: 'src/a.js',
          checks: [{ command }],
        }],
        manual_tests: [],
      }
      const result = await runMatrixChecks(matrix, cwd, {
        full: true,
        instrumentSuspectCommands: [command],
      })
      expect(result.failureKind).toBe('check_defect')
      expect(result.checkDefects).toBe(1)
      expect(result.results[0]).toMatchObject({ check: 'AT-INSTRUMENT', status: 'check_defect' })
      expect(result.issues[0].error).toMatch(/validación pre-implementación/)
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  test('sin la marca, el mismo comando es fallo de producto', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'harness-matrix-product-'))
    try {
      const matrix = {
        feature: 'P-1',
        automated_tests: [{
          name: 'AT-PRODUCT', artifact: 'src/a.js',
          checks: [{ command: `node -e "process.exit(1)"` }],
        }],
        manual_tests: [],
      }
      const result = await runMatrixChecks(matrix, cwd, { full: true })
      expect(result.failureKind).toBe('test_failed')
      expect(result.checkDefects).toBe(0)
      expect(result.failed).toBe(1)
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })
})
