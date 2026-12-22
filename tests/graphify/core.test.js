import os from 'os'
import { join } from 'path'
import { mkdtemp, mkdir, writeFile, rm } from 'fs/promises'
import { listCoreArtifacts, readCoreArtifact, formatCoreList } from '../../src/graphify/core.js'

async function writeArtifact(root, categoryDir, name, version, { status = 'active', appliesTo = null, related = [] } = {}) {
  const dir = join(root, categoryDir, name, version)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, '.core.md'), `# ${name} ${version}\n\ncontenido\n`, 'utf8')
  await writeFile(join(dir, 'meta.json'), JSON.stringify({
    status, version, category: categoryDir.replace(/s$/, ''), applies_to: appliesTo, related,
  }), 'utf8')
}

describe('Graphify core — list/show', () => {
  let root
  beforeEach(async () => {
    root = await mkdtemp(join(os.tmpdir(), 'harness-core-'))
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  test('lista artefactos del disco y elige la versión activa', async () => {
    await writeArtifact(root, 'components', 'definefield', 'v1', { status: 'superseded' })
    await writeArtifact(root, 'components', 'definefield', 'v2', { status: 'active', appliesTo: 'any', related: ['default-value'] })
    await writeArtifact(root, 'lessons', 'default-value', 'v1')

    const entries = await listCoreArtifacts({ root })
    expect(entries).toHaveLength(3)
    expect(formatCoreList(entries)).toContain('[component] definefield v2')

    const artifact = await readCoreArtifact('definefield', { root })
    expect(artifact.version).toBe('v2')
    expect(artifact.content).toContain('definefield v2')
  })

  test('show por versión exacta y error si no existe', async () => {
    await writeArtifact(root, 'components', 'definefield', 'v1')
    const artifact = await readCoreArtifact('definefield', { root, version: 'v1' })
    expect(artifact.version).toBe('v1')
    await expect(readCoreArtifact('no-existe', { root })).rejects.toThrow(/no encontrado/)
  })
})
