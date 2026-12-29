import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { runStartPreflight } from '../../src/qa/startPreflight.js'
import { readTicketState } from '../../src/state/ticketState.js'

describe('CLI-8: preflight de start antes de discovery', () => {
  test('servicio requerido caído bloquea y persiste environment_preflight.status=blocked', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-start-preflight-'))
    try {
      const res = await runStartPreflight({
        ticketId: 'T-1',
        harness: { qa: {} },
        cwd: dir,
        discovery: { environment: {
          services: [{ name: 'svc', required: true, healthcheck: 'node -e "process.exit(3)"' }],
          credentials: [], permissions: [], fixtures: [], resources: [],
        } },
      })
      expect(res.ran).toBe(true)
      expect(res.ok).toBe(false)
      expect(res.blocked).toBe(true)
      const state = await readTicketState('T-1', dir)
      expect(state.environment_preflight.status).toBe('blocked')
      expect(state.environment_preflight.missing).toEqual(['svc'])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('servicio sano deja environment_preflight.status=ok', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-start-preflight-'))
    try {
      const res = await runStartPreflight({
        ticketId: 'T-1',
        harness: { qa: {} },
        cwd: dir,
        discovery: { environment: {
          services: [{ name: 'svc', required: true, healthcheck: 'node -e "process.exit(0)"' }],
          credentials: [], permissions: [], fixtures: [], resources: [],
        } },
      })
      expect(res.ok).toBe(true)
      expect(res.blocked).toBe(false)
      const state = await readTicketState('T-1', dir)
      expect(state.environment_preflight.status).toBe('ok')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
