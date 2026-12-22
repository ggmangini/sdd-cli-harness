import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  emitProgress,
  readProgressEvents,
  lastProgressEvent,
  startHeartbeat,
} from '../../src/runtime/progressEvents.js'

describe('eventos de progreso (HC-23)', () => {
  test('emite y lee eventos por ticket', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-progress-'))
    try {
      await emitProgress(dir, { ticket: 'P-1', phase: 'tests', event: 'stage.start', detail: 'approve tests' })
      await emitProgress(dir, { ticket: 'P-1', phase: 'tests', event: 'stage.end', detail: 'exit 0' })
      const events = await readProgressEvents(dir, 'P-1')
      expect(events.map(e => e.event)).toEqual(['stage.start', 'stage.end'])
      expect((await lastProgressEvent(dir, 'P-1')).event).toBe('stage.end')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('heartbeat registra eventos mientras el proceso está en curso', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-progress-'))
    try {
      let ticks = 0
      const stop = startHeartbeat(dir, {
        ticketId: 'P-1',
        phase: 'merge',
        intervalMs: 10,
        onTick: () => { ticks++ },
      })
      await new Promise(resolve => setTimeout(resolve, 45))
      stop()
      expect(ticks).toBeGreaterThan(0)
      const events = await readProgressEvents(dir, 'P-1')
      expect(events.some(e => e.event === 'heartbeat')).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
