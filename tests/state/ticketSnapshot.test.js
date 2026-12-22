import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  snapshotTicketArtifacts,
  restoreTicketArtifacts,
  cleanupTicketSnapshot,
} from '../../src/state/ticketSnapshot.js'

describe('snapshot de artefactos del ticket', () => {
  test('restaura state/timeline aunque el checkout los haya eliminado', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-ticket-snapshot-'))
    try {
      const ticketDir = join(dir, 'progress', 'P-1')
      mkdirSync(ticketDir, { recursive: true })
      writeFileSync(join(ticketDir, 'state.json'), JSON.stringify({ gates: { qa: 'approved' } }))
      writeFileSync(join(ticketDir, 'timeline.jsonl'), '{"event":"command.start"}\n')

      const snapshot = await snapshotTicketArtifacts('P-1', dir)
      expect(snapshot).toBeTruthy()

      rmSync(ticketDir, { recursive: true, force: true })
      await restoreTicketArtifacts(snapshot, dir)

      expect(JSON.parse(readFileSync(join(ticketDir, 'state.json'), 'utf8')).gates.qa).toBe('approved')
      expect(readFileSync(join(ticketDir, 'timeline.jsonl'), 'utf8')).toContain('command.start')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('sin progreso del ticket no inventa snapshot', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-ticket-snapshot-empty-'))
    try {
      const snapshot = await snapshotTicketArtifacts('P-2', dir)
      expect(snapshot).toBeNull()
      await cleanupTicketSnapshot(snapshot)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
