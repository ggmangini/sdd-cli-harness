import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  writeGraphifyState,
  staleCacheTickets,
  invalidateGraphifyCaches,
} from '../../src/graphify/migrationState.js'

function tmp() {
  return mkdtempSync(join(tmpdir(), 'harness-mstate-'))
}

describe('migrationState — caches stale (F3)', () => {
  test('cache sin versión → stale; invalidar borra ambos archivos', async () => {
    const dir = tmp()
    try {
      await writeGraphifyState(dir, { active_generation: 1 })
      mkdirSync(join(dir, 'progress', 'T-1'), { recursive: true })
      writeFileSync(join(dir, 'progress', 'T-1', 'graphify_context.status.json'), JSON.stringify({ status: 'ready' }))
      writeFileSync(join(dir, 'progress', 'T-1', 'graphify_context.md'), '# ctx\n')

      const stale = await staleCacheTickets(dir)
      expect(stale).toContain('T-1')

      const { removed } = await invalidateGraphifyCaches(dir, stale)
      expect(removed).toBe(2)
      expect(existsSync(join(dir, 'progress', 'T-1', 'graphify_context.status.json'))).toBe(false)
      expect(existsSync(join(dir, 'progress', 'T-1', 'graphify_context.md'))).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('cache versionado y alineado no es stale', async () => {
    const dir = tmp()
    try {
      await writeGraphifyState(dir, { active_generation: 1 })
      mkdirSync(join(dir, 'progress', 'T-2'), { recursive: true })
      writeFileSync(join(dir, 'progress', 'T-2', 'graphify_context.status.json'), JSON.stringify({
        status: 'ready', context_cache_version: 2, chunker_version: 2, generation: 1,
      }))
      expect(await staleCacheTickets(dir)).toEqual([])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
