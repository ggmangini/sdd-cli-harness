import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  appendTimelineEvent,
  readTimeline,
  summarizeTimeline,
  formatTimelineSummary,
  timelinePath,
  trackCommand,
  finishActiveTimelines,
} from '../../src/runtime/ticketTimeline.js'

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
})
