import os from 'os'
import { join } from 'path'
import { mkdtemp, mkdir, writeFile, rm } from 'fs/promises'
import {
  rebuildGraph,
  loadGraph,
  expandGraphItems,
  relationsFor,
  addRelation,
} from '../../src/graphify/graph.js'

async function writeArtifact(root, category, name, version, { related = [], frontmatter = '' } = {}) {
  const dir = join(root, `${category}s`, name, version)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, '.core.md'), `# ${name}\n${frontmatter}\n\n## Descripción\n\ncontenido de ${name}\n`, 'utf8')
  await writeFile(join(dir, 'meta.json'), JSON.stringify({
    status: 'active', version, category, name, related,
  }), 'utf8')
}

describe('Graphify core — grafo real', () => {
  let root
  beforeEach(async () => {
    root = await mkdtemp(join(os.tmpdir(), 'harness-graph-'))
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  test('rebuildGraph crea nodos y aristas desde metadata/frontmatter', async () => {
    await writeArtifact(root, 'component', 'definefield', 'v1', {
      related: ['justifies:one-field-per-file'],
      frontmatter: 'depends_on: shared-helper\nscope: corporate',
    })
    await writeArtifact(root, 'decision', 'one-field-per-file', 'v1')
    await writeArtifact(root, 'guideline', 'shared-helper', 'v1')

    const graph = await rebuildGraph({ root })
    expect(graph.nodes).toHaveLength(3)
    expect(graph.edges.some(e => e.from === 'component/definefield' && e.to === 'decision/one-field-per-file' && e.type === 'justifies')).toBe(true)
    expect(graph.edges.some(e => e.from === 'component/definefield' && e.to === 'guideline/shared-helper' && e.type === 'depends-on')).toBe(true)
    // `scope` es metadata, no una arista hacia un nodo "corporate".
    expect(graph.edges.some(e => e.type === 'scope')).toBe(false)
  })

  test('expandGraphItems trae un salto y no entra en ciclos', async () => {
    await writeArtifact(root, 'component', 'a', 'v1', { related: ['b'] })
    await writeArtifact(root, 'component', 'b', 'v1', { related: ['a'] })
    await rebuildGraph({ root })

    const seed = [{ content: 'contenido de a', metadata: { name: 'a', category: 'component' } }]
    const expanded = await expandGraphItems(seed, { root, depth: 1, maxNodes: 8 })
    expect(expanded).toHaveLength(2)
    expect(expanded[1].content).toContain('contenido de b')
    expect(expanded[1].metadata.related_by).toBe('graph')
  })

  test('addRelation persiste en meta y sobrevive al rebuild', async () => {
    await writeArtifact(root, 'component', 'a', 'v1')
    await writeArtifact(root, 'decision', 'b', 'v1')
    await addRelation('a', 'b', { root, type: 'justifies' })
    const graph = await loadGraph({ root })
    expect(graph.edges.some(e => e.from === 'component/a' && e.to === 'decision/b' && e.type === 'justifies')).toBe(true)

    await rebuildGraph({ root })
    const again = await loadGraph({ root })
    expect(again.edges.some(e => e.from === 'component/a' && e.to === 'decision/b' && e.type === 'justifies')).toBe(true)
  })

  test('arista no resuelta se conserva y relationsFor la muestra', async () => {
    await writeArtifact(root, 'component', 'a', 'v1', { related: ['no-existe'] })
    const graph = await rebuildGraph({ root })
    const edge = graph.edges.find(e => e.to === 'no-existe')
    expect(edge).toBeTruthy()
    expect(edge.resolved).toBe(false)

    const rel = await relationsFor('a', { root })
    expect(rel.outgoing).toHaveLength(1)
  })
})
