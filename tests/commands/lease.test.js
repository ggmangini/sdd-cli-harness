import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ensureTicketState } from '../../src/state/ticketState.js'
import { leaseAction } from '../../src/commands/lease.js'

function makeDir() {
  const dir = mkdtempSync(join(tmpdir(), 'harness-lease-cmd-'))
  writeFileSync(join(dir, 'feature_list.json'), JSON.stringify([{
    id: 'id-1', name: 'Ticket', status: 'in_progress', jira_id: 'P-1',
    jira_status: 'In Progress', ticket_type: 'Story',
  }]), 'utf8')
  return dir
}

describe('harness lease', () => {
  test('status → acquire → conflicto → release', async () => {
    const dir = makeDir()
    try {
      await ensureTicketState('P-1', { cwd: dir })

      const empty = await leaseAction('status', { ticket: 'P-1' }, dir)
      expect(empty.lease).toBeNull()

      const acquired = await leaseAction('acquire', { ticket: 'P-1', owner: 'tui:1', ttl: 1 }, dir)
      expect(acquired.acquired).toBe(true)
      expect(acquired.lease.owner).toBe('tui:1')

      const status = await leaseAction('status', { ticket: 'P-1' }, dir)
      expect(status.lease).toMatchObject({ owner: 'tui:1', pid_alive: true })

      const conflict = await leaseAction('acquire', { ticket: 'P-1', owner: 'tui:2', ttl: 1 }, dir)
      expect(conflict.acquired).toBe(false)

      const wrongRelease = await leaseAction('release', { ticket: 'P-1', owner: 'tui:2' }, dir)
      expect(wrongRelease.released).toBe(false)

      const released = await leaseAction('release', { ticket: 'P-1', owner: 'tui:1' }, dir)
      expect(released.released).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
