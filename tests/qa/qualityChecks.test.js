import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { runQualityChecks } from '../../src/qa/qualityChecks.js'

describe('quality checks', () => {
  test('solo bloquea si blocking=true', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-quality-'))
    try {
      const advisory = await runQualityChecks([
        { name: 'lint', command: 'node -e "process.exit(1)"', blocking: false },
      ], dir)
      expect(advisory.results[0].status).toBe('failed')
      expect(advisory.blockingFailures).toBe(0)

      const blocking = await runQualityChecks([
        { name: 'typecheck', command: 'node -e "process.exit(1)"', blocking: true },
      ], dir)
      expect(blocking.blockingFailures).toBe(1)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('scope changed sin archivos se omite', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-quality-skip-'))
    try {
      const result = await runQualityChecks([
        { name: 'lint', command: 'node -e "process.exit(1)"', blocking: true, scope: 'changed' },
      ], dir, { changedFiles: [] })
      expect(result.results[0].status).toBe('skipped')
      expect(result.blockingFailures).toBe(0)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
