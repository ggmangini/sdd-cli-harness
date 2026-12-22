import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  acquireProjectLease,
  releaseProjectLease,
  renewProjectLease,
  readProjectLease,
} from '../../src/runtime/projectLease.js'

describe('lease de proyecto', () => {
  test('serializa owners, renueva y libera', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-project-lease-'))
    try {
      const first = await acquireProjectLease({ owner: 'a', ttlMs: 1000 }, dir)
      expect(first.acquired).toBe(true)
      expect(await readProjectLease(dir)).toMatchObject({ scope: 'project', owner: 'a' })

      const second = await acquireProjectLease({ owner: 'b' }, dir)
      expect(second.acquired).toBe(false)

      const renewed = await renewProjectLease({ owner: 'a', ttlMs: 60000 }, dir)
      expect(renewed.renewed).toBe(true)
      expect(Date.parse(renewed.lease.expires_at)).toBeGreaterThan(Date.parse(first.lease.expires_at))

      const wrong = await releaseProjectLease({ owner: 'b' }, dir)
      expect(wrong.released).toBe(false)
      expect(await readProjectLease(dir)).not.toBeNull()

      const released = await releaseProjectLease({ owner: 'a' }, dir)
      expect(released.released).toBe(true)
      expect(await readProjectLease(dir)).toBeNull()
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('un lease con PID muerto se puede reclamar', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-project-lease-'))
    try {
      await acquireProjectLease({ owner: 'dead', pid: 999999 }, dir)
      const next = await acquireProjectLease({ owner: 'alive', pid: process.pid }, dir)
      expect(next.acquired).toBe(true)
      expect(next.lease.owner).toBe('alive')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
