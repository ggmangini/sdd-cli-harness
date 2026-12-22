import { mkdtemp, mkdir, writeFile, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { filterByRelevance, resolveContextBudget } from '../../src/graphify/budget.js'
import { getQueryDepth } from '../../src/graphify/taxonomy.js'
import { expandGraphItems, rebuildGraph } from '../../src/graphify/graph.js'
import { planCoreMetadataRepair } from '../../src/migrations/graphify-legacy-metadata.js'

async function writeArtifact(root, category, name, version, { status = 'active', related = [] } = {}) {
  const dir = join(root, `${category}s`, name, version)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, '.core.md'), `# ${name}\n\n## Regla\n\ncontenido de ${name}\n`, 'utf8')
  await writeFile(join(dir, 'meta.json'), JSON.stringify({
    status, version, category, name, related, applies_to: 'any',
  }), 'utf8')
}

describe('Graphify - selección y metadata', () => {
  test('filterByRelevance no deja pasar ítems sin score y respeta min calibrado', () => {
    const items = [
      { id: 'a', score: 0.005 },
      { id: 'b', score: 0.8 },
      { id: 'c' },
    ]
    expect(filterByRelevance(items, { min_similarity: 0 }).map(i => i.id)).toEqual(['a', 'b'])
    expect(filterByRelevance(items, { min_similarity: 0.5 }).map(i => i.id)).toEqual(['b'])
    expect(resolveContextBudget({}).min_similarity).toBe(0)
  })

  test('el nivel 2 (proyecto) se consulta siempre, sin importar el tipo de ticket', () => {
    for (const type of ['Story', 'Task', 'Feature', 'Epic', 'Bug', 'Spike', '']) {
      expect(getQueryDepth(type)).toContain(2)
    }
  })

  test('expandGraphItems hereda el score de la semilla y marca provenance', async () => {
    const root = await mkdtemp(join(tmpdir(), 'graph-score-'))
    try {
      await writeArtifact(root, 'component', 'a', 'v1', { related: ['b'] })
      await writeArtifact(root, 'component', 'b', 'v1', { related: ['a'] })
      await rebuildGraph({ root })
      const seed = [{ content: 'contenido de a', score: 0.0042, metadata: { name: 'a', category: 'component' } }]
      const expanded = await expandGraphItems(seed, { root, depth: 1, maxNodes: 8 })
      expect(expanded).toHaveLength(2)
      expect(expanded[1].score).toBe(0.0042)
      expect(expanded[1].metadata.related_by).toBe('graph')
      expect(expanded[1].metadata.seed_id).toContain('component/a')
      expect(expanded[1].metadata.seed_score).toBe(0.0042)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('planCoreMetadataRepair completa status desde disco y marca huérfanos', () => {
    const artifacts = [
      { category: 'guideline', name: 'g1', version: 'v1', status: 'active', applies_to: 'any' },
      { category: 'guideline', name: 'g1', version: 'v2', status: 'superseded', applies_to: 'any' },
    ]
    const chunks = [
      { id: 'g1_v1_core#0', metadata: { name: 'g1', version: 'v1', category: 'guideline', kind: 'core' } },
      { id: 'g1_v2_core#0', metadata: { name: 'g1', version: 'v2', category: 'guideline', status: 'active' } },
      { id: 'orphan_v1_core#0', metadata: { name: 'no-existe', version: 'v1', category: 'lesson' } },
    ]
    const plan = planCoreMetadataRepair({ chunks, artifacts })
    expect(plan.stats.total).toBe(3)
    expect(plan.stats.orphans).toBe(1)
    const byId = new Map(plan.updates.map(u => [u.id, u.metadata]))
    expect(byId.get('g1_v1_core#0').status).toBe('active')
    expect(byId.get('g1_v2_core#0').status).toBe('superseded')
    expect(byId.get('orphan_v1_core#0').status).toBe('orphan')
    expect(byId.get('orphan_v1_core#0').orphan_reason).toBe('not_found_on_disk')
  })
})
