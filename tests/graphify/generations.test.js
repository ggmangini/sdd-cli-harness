import {
  resolveCollections,
  legacyCollections,
  generationCollections,
  detectGraphifyMigration,
  planGenerationIndex,
  verifyGeneration,
  activateGeneration,
  rollbackGeneration,
  SCHEMA_VERSION,
} from '../../src/graphify/generations.js'

describe('colecciones y resolución (M26.1)', () => {
  test('sin estado → legacy', () => {
    expect(resolveCollections(null, 'ABC')).toMatchObject({ project: 'project_abc', core: 'harness_core', generation: 1 })
  })

  test('con generación activa → __genN', () => {
    const state = { active_generation: 2, generations: { '2': { project_collection: 'project_abc__gen2', core_collection: 'harness_core__gen2' } } }
    expect(resolveCollections(state, 'ABC')).toMatchObject({ project: 'project_abc__gen2', core: 'harness_core', generation: 2 })
  })

  test('generationCollections', () => {
    expect(generationCollections('ABC', 1)).toEqual(legacyCollections('ABC'))
    expect(generationCollections('ABC', 2).project).toBe('project_abc__gen2')
    expect(generationCollections('ABC', 2).core).toBe('harness_core')
  })
})

describe('detectGraphifyMigration (M17.2)', () => {
  test('sin índice → needs_reindex', () => {
    const r = detectGraphifyMigration({ state: null })
    expect(r.needs_reindex).toBe(true)
    expect(r.reasons).toContain('index_missing')
  })

  test('índice legado sin versiones → reasons', () => {
    const r = detectGraphifyMigration({ state: { project: 'ABC', files: {} } })
    expect(r.needs_reindex).toBe(true)
    expect(r.reasons).toEqual(expect.arrayContaining(['chunker_version_missing', 'schema_version_missing']))
  })

  test('índice v2 → no reindex', () => {
    const r = detectGraphifyMigration({ state: { schema_version: SCHEMA_VERSION, chunker_version: 2, context_cache_version: 2, embedding_model: 'nomic-embed-text' } })
    expect(r.needs_reindex).toBe(false)
  })

  test('embedding distinto → reindex', () => {
    const r = detectGraphifyMigration({ state: { schema_version: 2, chunker_version: 2, context_cache_version: 2, embedding_model: 'otro' } })
    expect(r.reasons).toContain('embedding_model_changed')
  })

  test('F3: caches por ticket → stale_caches, no needs_reindex', () => {
    const state = { schema_version: 2, chunker_version: 2, context_cache_version: 2, embedding_model: 'nomic-embed-text' }
    const r = detectGraphifyMigration({ state, caches: [{ ticket: 'T-1' }] })
    expect(r.needs_reindex).toBe(false)
    expect(r.stale_caches).toEqual([{ ticket: 'T-1', reason: 'cache_version_missing' }])
    expect(r.stale_caches_count).toBe(1)
  })
})

describe('planGenerationIndex / verifyGeneration (M17.4)', () => {
  test('plan calcula staging __genN', () => {
    const p = planGenerationIndex({ projectId: 'ABC', generation: 2, files: ['a', 'b'] })
    expect(p.staging.project).toBe('project_abc__gen2')
    expect(p.files).toHaveLength(2)
  })

  test('verify ok con chunks únicos; falla con duplicado/sin docs', () => {
    expect(verifyGeneration({ documents: [{ base_id: 'a', chunk: 0 }, { base_id: 'a', chunk: 1 }] }).ok).toBe(true)
    expect(verifyGeneration({ documents: [{ base_id: 'a', chunk: 0 }, { base_id: 'a', chunk: 0 }] }).ok).toBe(false)
    expect(verifyGeneration({ documents: [] }).ok).toBe(false)
    expect(verifyGeneration({ documents: [{ base_id: 'a', chunk: 0 }], requireScores: true }).ok).toBe(false)
    expect(verifyGeneration({
      collection: 'project_abc__gen2',
      expectedCollection: 'project_abc__gen3',
      documents: [{ base_id: 'a', chunk: 0, metadata: { project: 'ABC' } }],
      projectId: 'ABC',
    }).ok).toBe(false)
    expect(verifyGeneration({
      collection: 'project_abc__gen2',
      expectedCollection: 'project_abc__gen2',
      documents: [{ base_id: 'a', chunk: 0, metadata: { project: 'OTRO' } }],
      projectId: 'ABC',
    }).ok).toBe(false)
  })
})

describe('activateGeneration / rollbackGeneration (M17.4/M26.2)', () => {
  test('activa gen 2 y retira gen 1; resetea needs_reindex', () => {
    const state = { active_generation: 1, needs_reindex: true, generations: { '1': { status: 'active' } } }
    const next = activateGeneration({ state, generation: 2, collections: { project: 'p2', core: 'c2' } })
    expect(next.active_generation).toBe(2)
    expect(next.generations['1'].status).toBe('retired')
    expect(next.generations['2']).toMatchObject({ project_collection: 'p2', core_collection: 'c2', status: 'active' })
    expect(next.needs_reindex).toBe(false)
  })

  test('rollback vuelve a la generación anterior verificada', () => {
    const state = { active_generation: 2, generations: { '1': { status: 'retired' }, '2': { status: 'active' } } }
    const next = rollbackGeneration({ state })
    expect(next.active_generation).toBe(1)
    expect(next.generations['1'].status).toBe('active')
  })

  test('rollback sin generación previa → error', () => {
    expect(rollbackGeneration({ state: { active_generation: 1, generations: { '1': { status: 'active' } } } }).rollback_error).toBe('no_previous_generation')
  })
})
