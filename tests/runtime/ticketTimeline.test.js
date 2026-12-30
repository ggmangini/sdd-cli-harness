import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  appendTimelineEvent,
  readTimeline,
  readTimelineSync,
  summarizeTimeline,
  formatTimelineSummary,
  timelinePath,
  trackCommand,
  finishActiveTimelines,
} from '../../src/runtime/ticketTimeline.js'
import {
  appendAgentEvent,
  normalizeAgentEvent,
  agentOutcomeFromRun,
} from '../../src/runtime/agentEvents.js'

function makeDir() {
  return mkdtempSync(join(tmpdir(), 'harness-timeline-'))
}

describe('ticket timeline', () => {
  test('append y lectura por ticket en progress/<ticket>/timeline.jsonl', async () => {
    const dir = makeDir()
    try {
      await appendTimelineEvent(dir, 'P-1', {
        command: 'approve tests', phase: 'tests', event: 'command.end',
        durationMs: 1200, outcome: 'ok',
      })
      await appendTimelineEvent(dir, 'P-2', {
        command: 'approve merge', phase: 'merge', event: 'command.end',
        durationMs: 3000, outcome: 'ok',
      })
      const one = await readTimeline(dir, 'P-1')
      expect(one).toHaveLength(1)
      expect(one[0].command).toBe('approve tests')
      expect(one[0].durationMs).toBe(1200)
      expect(readFileSync(timelinePath(dir, 'P-1'), 'utf8')).toContain('approve tests')
      expect(await readTimeline(dir, 'P-2')).toHaveLength(1)
      expect(await readTimeline(dir, 'P-3')).toEqual([])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('resumen separa comandos de agentes y no mezcla tiempos', () => {
    const summary = summarizeTimeline([
      { at: '2026-01-01T00:00:00.000Z', command: 'approve tests', event: 'command.end', durationMs: 1000 },
      { at: '2026-01-01T00:00:01.000Z', command: 'approve tests', event: 'command.end', durationMs: 2000 },
      { at: '2026-01-01T00:00:02.000Z', command: 'agent', agent: 'opencode', event: 'agent.end', durationMs: 5000 },
    ])
    expect(summary.events).toBe(3)
    expect(summary.commands['approve tests']).toEqual({ runs: 2, durationMs: 3000 })
    expect(summary.agents.opencode).toEqual({ runs: 1, durationMs: 5000 })
    expect(formatTimelineSummary(summary).join('\n')).toContain('agente opencode')
  })

  test('D-6: finishActiveTimelines escribe el command.end una sola vez', async () => {
    const dir = makeDir()
    try {
      trackCommand('approve merge', 'P-9', dir)
      finishActiveTimelines(0)
      finishActiveTimelines(0)

      const events = await readTimeline(dir, 'P-9')
      expect(events.map(e => e.event)).toEqual(['command.start', 'command.end'])
      expect(events[1].outcome).toBe('ok')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('H10: un cierre abortado registra outcome aborted', async () => {
    const dir = makeDir()
    try {
      const tracker = trackCommand('approve tests', 'P-10', dir)
      tracker.finish(130, 'aborted')
      const events = await readTimeline(dir, 'P-10')
      expect(events[1].outcome).toBe('aborted')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('CLI-7: evento de agente usa el contrato genérico (session/role/source/outcome/reason)', async () => {
    const dir = makeDir()
    try {
      await appendAgentEvent(dir, 'P-11', {
        role: 'programador',
        phase: 'implementation',
        session_id: 'child-1',
        parent_session_id: 'parent-1',
        event: 'agent.error',
        outcome: 'timeout',
        reason: 'tool_timeout',
        duration_ms: 1234,
        source: 'cli-worker',
      })
      const events = await readTimeline(dir, 'P-11')
      expect(events).toHaveLength(1)
      expect(events[0]).toMatchObject({
        ticket: 'P-11',
        role: 'programador',
        phase: 'implementation',
        session_id: 'child-1',
        parent_session_id: 'parent-1',
        event: 'agent.error',
        outcome: 'timeout',
        reason: 'tool_timeout',
        durationMs: 1234,
        duration_ms: 1234,
        agent: 'programador',
        source: 'cli-worker',
      })
      expect(normalizeAgentEvent({ role: 'qa', event: 'agent.start', source: 'external-hook' }))
        .toMatchObject({ phase: 'qa', outcome: 'running', source: 'external-hook' })
      expect(agentOutcomeFromRun({ code: 0 })).toEqual({ outcome: 'ok', reason: null })
      expect(agentOutcomeFromRun({ code: 124, timedOut: true, failureKind: 'tool_timeout' }))
        .toEqual({ outcome: 'timeout', reason: 'tool_timeout' })
      expect(agentOutcomeFromRun({ code: 127, environmentBlocked: true, failureKind: 'environment_blocked' }))
        .toMatchObject({ outcome: 'blocked' })
      expect(agentOutcomeFromRun({ code: 1, failureKind: 'test_failed' }))
        .toEqual({ outcome: 'failed', reason: 'test_failed' })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('CLI-8: timeline/status incluye eventos externos agent.* y external_untracked sin inventar lifecycle', async () => {
    const dir = makeDir()
    try {
      mkdirSync(join(dir, '.harness', 'telemetry'), { recursive: true })
      writeFileSync(join(dir, '.harness', 'telemetry', 'tools.jsonl'), [
        JSON.stringify({
          ts: '2026-01-01T00:00:10.000Z', ticket: 'P-12', role: 'qa', phase: 'qa',
          session_id: 'ext-1', parent_session_id: 'leader-1', event: 'agent.start',
          outcome: 'running', source: 'external-hook',
        }),
        JSON.stringify({
          ts: '2026-01-01T00:00:12.000Z', ticket: 'P-12', role: 'qa', phase: 'qa',
          session_id: 'ext-1', parent_session_id: 'leader-1', event: 'agent.end',
          outcome: 'ok', duration_ms: 2000, source: 'external-hook',
        }),
        JSON.stringify({
          ts: '2026-01-01T00:00:13.000Z', ticket: 'P-12', role: 'leader', phase: 'merge',
          session_id: 'ext-1', event: 'agent.continue_failed', outcome: 'failed',
          reason: 'session_not_found', source: 'external-hook',
        }),
        JSON.stringify({
          ts: '2026-01-01T00:00:14.000Z', ticket: 'OTRO-1', role: 'qa',
          event: 'agent.end', outcome: 'ok', source: 'external-hook',
        }),
      ].join('\n') + '\n')
      await appendTimelineEvent(dir, 'P-12', {
        event: 'command.end', command: 'approve tests', phase: 'tests',
        durationMs: 500, outcome: 'ok',
      })

      const events = await readTimeline(dir, 'P-12')
      expect(events.filter(event => event.ticket === 'OTRO-1')).toEqual([])
      expect(events.filter(event => String(event.event).startsWith('agent.'))).toHaveLength(3)
      // `status` usa la lectura síncrona: también debe incluir eventos externos.
      const syncEvents = readTimelineSync(dir, 'P-12')
      expect(syncEvents.filter(event => String(event.event).startsWith('agent.'))).toHaveLength(3)

      const summary = summarizeTimeline(events, { externalUntracked: 2 })
      expect(summary.external).toMatchObject({
        events: 3,
        continueFailed: 1,
        untracked: 2,
      })
      const text = formatTimelineSummary(summary).join('\n')
      expect(text).toContain('eventos externos (external-hook): 3')
      expect(text).toContain('continuación fallida: 1')
      expect(text).toContain('subagentes sin lifecycle reportado (external_untracked): 2')

      const noExternal = summarizeTimeline([
        { at: '2026-01-01T00:00:00.000Z', command: 'approve tests', event: 'command.end', durationMs: 1000 },
      ])
      expect(noExternal.external).toEqual({ events: 0, continueFailed: 0, errors: 0, untracked: 0 })
      expect(formatTimelineSummary(noExternal).join('\n')).not.toContain('external_untracked')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
