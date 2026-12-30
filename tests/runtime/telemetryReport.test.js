import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  readTelemetry,
  readAgentEvents,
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

  test('CLI-8: resume eventos agent.* externos y marca subagentes sin lifecycle (external_untracked)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'telemetry-'))
    try {
      mkdirSync(join(dir, '.harness', 'telemetry'), { recursive: true })
      writeFileSync(join(dir, TELEMETRY_FILE), [
        JSON.stringify({
          ts: '2026-01-01T00:00:01.000Z', ticket: 'P-1', role: 'qa', phase: 'qa',
          session_id: 's1', event: 'agent.start', outcome: 'running', source: 'external-hook',
        }),
        JSON.stringify({
          ts: '2026-01-01T00:00:03.000Z', ticket: 'P-1', role: 'qa', phase: 'qa',
          session_id: 's1', event: 'agent.continue_failed', outcome: 'failed',
          reason: 'session_not_found', source: 'external-hook',
        }),
        JSON.stringify({
          ts: '2026-01-01T00:00:04.000Z', ticket: 'P-1', phase: 'tool.before',
          tool: 'delegate', session_id: 's2', subagent: true, external_untracked: true,
          source: 'opencode-plugin',
        }),
        JSON.stringify({
          ts: '2026-01-01T00:00:05.000Z', ticket: 'P-1', phase: 'tool.after',
          tool: 'delegate', session_id: 's3', subagent: true, external_untracked: true,
          source: 'opencode-plugin',
        }),
      ].join('\n') + '\n')

      const entries = await readTelemetry(dir)
      const summary = summarizeTelemetry(entries)
      expect(summary.agentEvents).toBe(2)
      expect(summary.externalEvents).toBe(2)
      expect(summary.continueFailed).toBe(1)
      expect(summary.byAgentEvent).toMatchObject({ 'agent.start': 1, 'agent.continue_failed': 1 })
      expect(summary.externalUntracked).toBe(2)
      expect(summary.runs).toBe(2)

      const events = await readAgentEvents(dir, { ticket: 'P-1' })
      expect(events.map(event => event.event)).toEqual(['agent.start', 'agent.continue_failed'])
      expect(events[0]).toMatchObject({ role: 'qa', session_id: 's1', source: 'external-hook' })

      const text = formatTelemetrySummary(summary).join('\n')
      expect(text).toContain('agentes: 2 evento(s) | externos: 2 | continuaciones fallidas: 1')
      expect(text).toContain('subagentes sin lifecycle reportado (external_untracked): 2')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('sin eventos externos no fabrica external_untracked', () => {
    const summary = summarizeTelemetry([
      { queue_ms: 10, exec_ms: 20, outcome: 'ok', failureKind: 'ok' },
    ])
    expect(summary.externalUntracked).toBe(0)
    const text = formatTelemetrySummary(summary).join('\n')
    expect(text).not.toContain('external_untracked')
    expect(text).not.toContain('eventos externos')
  })
})
