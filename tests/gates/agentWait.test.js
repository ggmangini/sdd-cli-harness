import { mkdtempSync, mkdirSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ticketIdFromPaths, waitForAgentFilesLoop } from '../../src/gates/agentWait.js'
import { readTimeline } from '../../src/runtime/ticketTimeline.js'

describe('spans de agente en la timeline', () => {
  test('deduce el ticket del path observado', () => {
    expect(ticketIdFromPaths(['progress/P-1/qa_matrix.json'])).toBe('P-1')
    expect(ticketIdFromPaths(['otro.txt'])).toBeNull()
  })

  test('espera externa registra agent.start y agent.end', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-agent-span-'))
    const had = Object.prototype.hasOwnProperty.call(process.stdin, 'isTTY')
    const previous = process.stdin.isTTY
    try {
      mkdirSync(join(dir, 'progress', 'P-1'), { recursive: true })
      Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true })

      const ok = await waitForAgentFilesLoop(
        ['progress/P-1/missing.json'],
        dir,
        10,
        'qa',
      )
      expect(ok).toBe(false)

      const events = await readTimeline(dir, 'P-1')
      expect(events.map(event => event.event)).toEqual(['agent.start', 'agent.end'])
      expect(events[0].agent).toBe('qa')
      expect(events[1].agent).toBe('qa')
      expect(events[1].durationMs).not.toBeNull()
      expect(events[0]).toMatchObject({
        role: 'qa', phase: 'qa', outcome: 'running', source: 'cli-observer',
      })
      expect(events[1]).toMatchObject({
        role: 'qa', phase: 'qa', outcome: 'no_worker', reason: 'no_worker', source: 'cli-observer',
      })
    } finally {
      if (had) Object.defineProperty(process.stdin, 'isTTY', { value: previous, configurable: true })
      else delete process.stdin.isTTY
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
