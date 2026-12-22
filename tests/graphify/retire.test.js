import os from 'os'
import { join } from 'path'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'fs/promises'
import { retireCoreArtifact } from '../../src/graphify/retire.js'
import { listCoreArtifacts, filterCoreEntries, readCoreArtifact } from '../../src/graphify/core.js'
import { isActiveCoreItem } from '../../src/graphify/items.js'

async function addComponent(root, name = 'demo', version = 'v1', status = 'active') {
  const dir = join(root, 'components', name, version)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, '.core.md'), '# Component\n\n## Descripción\n\nalgo\n', 'utf8')
  await writeFile(join(dir, 'meta.json'), JSON.stringify({
    status, version, category: 'component', name, applies_to: 'global',
  }), 'utf8')
  return dir
}

describe('core retire', () => {
  test('retira el activo, lo saca del listado por defecto y es idempotente', async () => {
    const root = await mkdtemp(join(os.tmpdir(), 'harness-core-retire-'))
    try {
      const dir = await addComponent(root)
      const result = await retireCoreArtifact('demo', { root, reason: 'obsoleto', retiredBy: 'tester' })
      expect(result.noop).toBe(false)
      const meta = JSON.parse(await readFile(join(dir, 'meta.json'), 'utf8'))
      expect(meta.status).toBe('retired')
      expect(meta.retired_reason).toBe('obsoleto')
      expect(meta.retired_by).toBe('tester')

      const entries = await listCoreArtifacts({ root })
      expect(filterCoreEntries(entries)).toHaveLength(0)
      expect(filterCoreEntries(entries, { status: 'retired' })).toHaveLength(1)

      const shown = await readCoreArtifact('demo', { root })
      expect(shown.status).toBe('retired')
      expect(shown.retired_reason).toBe('obsoleto')

      const again = await retireCoreArtifact('demo', { root, reason: 'obsoleto' })
      expect(again.noop).toBe(true)
    } finally { await rm(root, { recursive: true, force: true }) }
  })

  test('exige reason y nombre existente', async () => {
    const root = await mkdtemp(join(os.tmpdir(), 'harness-core-retire-'))
    try {
      await addComponent(root)
      await expect(retireCoreArtifact('demo', { root })).rejects.toThrow(/--reason/)
      await expect(retireCoreArtifact('no-existe', { root, reason: 'x' })).rejects.toThrow(/no encontrado/)
    } finally { await rm(root, { recursive: true, force: true }) }
  })

  test('isActiveCoreItem excluye retired/superseded solo en nivel 3', () => {
    expect(isActiveCoreItem({ level: 3, metadata: { status: 'active' } })).toBe(true)
    expect(isActiveCoreItem({ level: 3, metadata: { status: 'retired' } })).toBe(false)
    expect(isActiveCoreItem({ level: 3, metadata: { status: 'superseded' } })).toBe(false)
    expect(isActiveCoreItem({ level: 3, metadata: {} })).toBe(false)
    expect(isActiveCoreItem({ level: 2, metadata: { status: 'retired' } })).toBe(true)
  })
})
