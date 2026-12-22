import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { readMergeState, writeMergeState, mergeStatePath } from '../../src/state/mergeState.js'

describe('mergeState', () => {
  test('escribe y lee el estado de cierre', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'merge-state-'))
    try {
      expect(await readMergeState('PROJ-1', dir)).toBe(null)

      await writeMergeState('PROJ-1', { merged: true, pr: 17 }, dir)
      let state = await readMergeState('PROJ-1', dir)
      expect(state.merged).toBe(true)
      expect(state.pr).toBe(17)
      expect(state.feature).toBe('PROJ-1')

      await writeMergeState('PROJ-1', { tag: 'v1.2.3' }, dir)
      state = await readMergeState('PROJ-1', dir)
      expect(state.merged).toBe(true)
      expect(state.tag).toBe('v1.2.3')
      expect(mergeStatePath('PROJ-1', dir)).toContain('merge_state.json')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('release_skipped se conserva en el estado', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'merge-state-'))
    try {
      await writeMergeState('PROJ-1', { merged: true, release_skipped: true }, dir)
      const state = await readMergeState('PROJ-1', dir)
      expect(state.merged).toBe(true)
      expect(state.release_skipped).toBe(true)
      expect(state.phase).toBe('tagged')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('A-31: un legacy parcial no borra merged/pr del estado canonico', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'merge-state-'))
    try {
      const { writeFileSync, mkdirSync } = await import('fs')
      await writeMergeState('PROJ-1', { merged: true, pr: 22, base_branch: 'main' }, dir)
      // El legacy queda viejo/parcial (sin merged/pr), como tras un cierre parcial.
      mkdirSync(join(dir, 'progress', 'PROJ-1'), { recursive: true })
      writeFileSync(join(dir, 'progress', 'PROJ-1', 'merge_state.json'),
        JSON.stringify({ feature: 'PROJ-1', tag: null, updated_at: '2020-01-01T00:00:00.000Z' }))

      await writeMergeState('PROJ-1', { tag: 'v1.0.1' }, dir)
      const state = await readMergeState('PROJ-1', dir)
      expect(state.merged).toBe(true)
      expect(state.pr).toBe(22)
      expect(state.base_branch).toBe('main')
      expect(state.tag).toBe('v1.0.1')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('tolera JSON corrupto y no revienta', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'merge-state-'))
    try {
      const { writeFileSync, mkdirSync } = await import('fs')
      mkdirSync(join(dir, 'progress', 'PROJ-1'), { recursive: true })
      writeFileSync(join(dir, 'progress', 'PROJ-1', 'merge_state.json'), '{ roto')
      expect(await readMergeState('PROJ-1', dir)).toBe(null)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
