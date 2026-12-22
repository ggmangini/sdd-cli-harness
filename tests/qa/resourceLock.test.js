import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { acquireResourceLock, withResourceLock, matrixHasExclusive, resourceLockPath, ResourceLockedError, isPidAlive } from '../../src/qa/resourceLock.js'

describe('resource locks', () => {
  test('serializa dos adquisiciones del mismo recurso', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-lock-'))
    try {
      const order = []
      await Promise.all([
        withResourceLock('db', async () => {
          order.push('a-start')
          await new Promise(resolve => setTimeout(resolve, 50))
          order.push('a-end')
        }, { cwd: dir }),
        withResourceLock('db', async () => {
          order.push('b-start')
          order.push('b-end')
        }, { cwd: dir }),
      ])
      const aStart = order.indexOf('a-start')
      const aEnd = order.indexOf('a-end')
      const bStart = order.indexOf('b-start')
      const bEnd = order.indexOf('b-end')
      expect(aEnd < bStart || bEnd < aStart).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('detecta tests exclusive o mutates', () => {
    expect(matrixHasExclusive({ automated_tests: [{ name: 'A', exclusive: true }] })).toBe(true)
    expect(matrixHasExclusive({ automated_tests: [{ name: 'A', checks: [{ command: 'x', mutates: true }] }] })).toBe(true)
    expect(matrixHasExclusive({ automated_tests: [{ name: 'A', checks: ['echo'] }] })).toBe(false)
  })
  test('un lock de un PID muerto se libera sin esperar staleMs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-lock-'))
    try {
      const file = resourceLockPath('db', dir)
      mkdirSync(join(dir, '.harness', 'locks'), { recursive: true })
      writeFileSync(file, JSON.stringify({ pid: 999999, at: new Date().toISOString() }), 'utf8')
      const release = await acquireResourceLock('db', { cwd: dir, timeoutMs: 500, pollMs: 10, staleMs: 60 * 60 * 1000 })
      expect(typeof release).toBe('function')
      await release()
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('un lock de un PID vivo no se roba y el timeout clasifica entorno', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-lock-'))
    try {
      const file = resourceLockPath('db', dir)
      mkdirSync(join(dir, '.harness', 'locks'), { recursive: true })
      writeFileSync(file, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), 'utf8')
      await expect(acquireResourceLock('db', {
        cwd: dir, timeoutMs: 50, pollMs: 10, staleMs: 60 * 60 * 1000,
      })).rejects.toMatchObject({ name: 'ResourceLockedError', kind: 'environment_blocked', owner: 'human' })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('isPidAlive distingue el proceso actual de un PID inexistente', () => {
    expect(isPidAlive(process.pid)).toBe(true)
    expect(isPidAlive(999999)).toBe(false)
  })
})
