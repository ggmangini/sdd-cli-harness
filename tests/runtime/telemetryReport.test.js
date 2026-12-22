import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  readTelemetry,
  summarizeTelemetry,
  formatTelemetrySummary,
  TELEMETRY_FILE,
} from '../../src/runtime/telemetryReport.js'

describe('reporte de telemetría', () => {
  test('lee JSONL y resume cola/ejecución/modelo', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'telemetry-'))
    try {
      mkdirSync(join(dir, '.harness', 'telemetry'), { recursive: true })
      writeFileSync(join(dir, TELEMETRY_FILE), [
        JSON.stringify({ queue_ms: 100, exec_ms: 900, outcome: 'ok', failureKind: 'ok', model_ms: null }),
        JSON.stringify({ queue_ms: 50, exec_ms: 200, outcome: 'timeout', failureKind: 'tool_timeout', environmentBlocked: false }),
        JSON.stringify({ queue_ms: 0, exec_ms: 50, outcome: 'exit_nonzero', failureKind: 'environment_blocked', environmentBlocked: true }),
      ].join('\n') + '\n')

      const entries = await readTelemetry(dir)
      expect(entries).toHaveLength(3)
      const summary = summarizeTelemetry(entries)
      expect(summary.runs).toBe(3)
      expect(summary.queueMs).toBe(150)
      expect(summary.execMs).toBe(1150)
      expect(summary.environmentBlocked).toBe(1)
      expect(summary.byFailureKind.tool_timeout).toBe(1)

      const lines = formatTelemetrySummary(summary)
      expect(lines.join(' ')).toContain('cola 150 ms')
      expect(lines.join(' ')).toContain('entorno bloqueado: 1')
      expect(lines.join(' ')).toContain('modelo: sin dato')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('sin archivo devuelve lista vacía', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'telemetry-'))
    try {
      expect(await readTelemetry(dir)).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
