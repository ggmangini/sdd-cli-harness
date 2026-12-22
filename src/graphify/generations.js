// Versionado y generaciones del índice Graphify (M17, M26). Funciones puras
// sobre el estado `.harness/graphify-index.json`; la E/S vive en el indexer.

export const SCHEMA_VERSION = 2
export const CHUNKER_VERSION = 2
export const CONTEXT_CACHE_VERSION = 2
export const DEFAULT_EMBEDDING_MODEL = 'nomic-embed-text'

export function migrationTarget(embeddingModel = DEFAULT_EMBEDDING_MODEL) {
  return {
    schema_version: SCHEMA_VERSION,
    chunker_version: CHUNKER_VERSION,
    context_cache_version: CONTEXT_CACHE_VERSION,
    embedding_model: embeddingModel,
  }
}

function safeId(projectId) {
  return String(projectId ?? '').trim().replace(/[^a-z0-9]/gi, '_').toLowerCase() || 'default'
}

// Nombres legacy (generación 1).
export function legacyCollections(projectId) {
  return {
    project: `project_${safeId(projectId)}`,
    core: 'harness_core',
    corporate: 'harness_corporate',
  }
}

// Nombres de una generación >= 2: `__genN`.
export function generationCollections(projectId, generation) {
  const legacy = legacyCollections(projectId)
  const g = Number(generation)
  if (!Number.isFinite(g) || g <= 1) return legacy
  return {
    project: `${legacy.project}__gen${g}`,
    // El core es global (nivel 3): no se generación-scopea.
    core: legacy.core,
    corporate: legacy.corporate,
  }
}

// Resuelve las colecciones activas desde el estado. Sin estado → legacy (no
// rompe proyectos viejos). La query debe usar esto, no nombres fijos.
export function resolveCollections(state, projectId) {
  const legacy = legacyCollections(projectId)
  if (state?.project && state.project !== projectId) {
    return { ...legacy, generation: 1 }
  }
  const active = Number(state?.active_generation ?? 1)
  const gen = state?.generations?.[String(active)] ?? null
  if (gen && gen.project_collection) {
    return {
      project: gen.project_collection,
      core: legacy.core,
      corporate: legacy.corporate,
      generation: active,
    }
  }
  return { ...legacy, generation: 1 }
}

// Detección de migración (M17.2). Puro.
export function detectGraphifyMigration({
  state = null,
  caches = [],
  embeddingModel = DEFAULT_EMBEDDING_MODEL,
  target = null,
} = {}) {
  const tgt = target ?? migrationTarget(embeddingModel)
  const indexReasons = []
  const current = {
    schema_version: state?.schema_version ?? null,
    chunker_version: state?.chunker_version ?? null,
    context_cache_version: state?.context_cache_version ?? null,
    embedding_model: state?.embedding_model ?? null,
  }
  if (state == null) indexReasons.push('index_missing')
  else {
    if (current.schema_version == null) indexReasons.push('schema_version_missing')
    else if (current.schema_version < tgt.schema_version) indexReasons.push('schema_version_outdated')
    if (current.chunker_version == null) indexReasons.push('chunker_version_missing')
    else if (current.chunker_version < tgt.chunker_version) indexReasons.push('chunker_version_outdated')
    if (current.context_cache_version == null) indexReasons.push('context_cache_version_missing')
    else if (current.context_cache_version < tgt.context_cache_version) indexReasons.push('context_cache_version_outdated')
    if (current.embedding_model && current.embedding_model !== tgt.embedding_model) indexReasons.push('embedding_model_changed')
  }

  // Caches por ticket: NO son parte de `needs_reindex` (que es del índice). Se
  // reportan aparte para invalidar sin forzar un reindex global (F3).
  const staleCaches = []
  for (const cache of caches ?? []) {
    if (cache == null) continue
    if (cache.context_cache_version == null) {
      staleCaches.push({ ticket: cache.ticket ?? null, reason: 'cache_version_missing' })
    } else if (Number(cache.context_cache_version) < tgt.context_cache_version) {
      staleCaches.push({ ticket: cache.ticket ?? null, reason: 'cache_version_outdated' })
    }
  }

  const collections = []
  if (state?.generations) {
    for (const gen of Object.values(state.generations)) {
      if (gen?.project_collection) collections.push(gen.project_collection)
      if (gen?.core_collection) collections.push(gen.core_collection)
    }
  }
  return {
    needs_reindex: indexReasons.length > 0,
    reasons: [...new Set(indexReasons)],
    stale_caches: staleCaches,
    stale_caches_count: staleCaches.length,
    current,
    target: tgt,
    collections: [...new Set(collections)],
  }
}

// Plan de indexación por generación (M17.4). Puro.
export function planGenerationIndex({ projectId = '', level = 2, generation = 2, files = [] } = {}) {
  const g = Number(generation)
  return {
    level,
    generation: g,
    files: [...files],
    staging: generationCollections(projectId, g),
    actions: [
      `indexar ${files.length} archivo(s) con chunker v${CHUNKER_VERSION} en staging`,
      'verificar un base_id por documento, sin chunk duplicado y con score',
      `activar generación ${g} solo si verifica`,
    ],
  }
}

// Verificación de una generación (M17.4). `documents` = chunks de la colección
// staging: [{ base_id, chunk, score }]. Puro.
export function verifyGeneration({
  collection = null,
  expectedCollection = null,
  projectId = null,
  documents = [],
  requireScores = false,
} = {}) {
  const problems = []
  if (expectedCollection && collection !== expectedCollection) {
    problems.push(`colección inesperada: ${collection} (esperaba ${expectedCollection})`)
  }
  if (!Array.isArray(documents) || documents.length === 0) problems.push('sin documentos')
  const byBase = new Map()
  for (const doc of documents ?? []) {
    const base = doc?.base_id ?? doc?.metadata?.base_id ?? null
    if (!base) { problems.push('documento sin base_id'); continue }
    if (projectId && doc?.metadata?.project !== projectId) {
      problems.push(`documento de otro proyecto: ${base}`)
    }
    if (!byBase.has(base)) byBase.set(base, [])
    byBase.get(base).push(doc)
    if (requireScores && !Number.isFinite(Number(doc?.score))) problems.push(`sin score: ${base}`)
  }
  for (const [base, docs] of byBase) {
    const chunks = docs.map(d => Number(d?.chunk ?? d?.metadata?.chunk)).filter(Number.isFinite)
    if (new Set(chunks).size !== chunks.length) problems.push(`chunk duplicado en ${base}`)
  }
  return { ok: problems.length === 0, problems: [...new Set(problems)], collection }
}

// Activa una generación verificada y retira la anterior (M17.4). Puro.
export function activateGeneration({ state = {}, generation, collections = null, level = 2 } = {}) {
  const g = Number(generation)
  const next = structuredClone(state ?? {})
  next.schema_version = SCHEMA_VERSION
  next.chunker_version = CHUNKER_VERSION
  next.context_cache_version = CONTEXT_CACHE_VERSION
  next.active_generation = g
  next.generations = next.generations ?? {}
  const colls = collections ?? next.generations[String(g)] ?? {}
  next.generations[String(g)] = {
    ...(next.generations[String(g)] ?? {}),
    project_collection: colls.project ?? next.generations[String(g)]?.project_collection ?? null,
    core_collection: colls.core ?? next.generations[String(g)]?.core_collection ?? null,
    status: 'active',
    verified_at: new Date().toISOString(),
  }
  for (const [key, gen] of Object.entries(next.generations)) {
    if (Number(key) === g) continue
    if (gen.status === 'active') gen.status = 'retired'
  }
  next.needs_reindex = false
  next.reindex_reasons = []
  return next
}

// Rollback a la generación anterior verificada (M17.4/M26.2). Puro.
export function rollbackGeneration({ state = {} } = {}) {
  const next = structuredClone(state ?? {})
  const gens = next.generations ?? {}
  const current = Number(next.active_generation ?? 0)
  const candidates = Object.entries(gens)
    .filter(([key, gen]) => Number(key) < current && ['retired', 'verified', 'active'].includes(gen.status))
    .sort((a, b) => Number(b[0]) - Number(a[0]))
  if (candidates.length === 0) return { ...next, rollback_error: 'no_previous_generation' }
  const [key] = candidates[0]
  next.active_generation = Number(key)
  for (const [k, gen] of Object.entries(next.generations)) {
    gen.status = Number(k) === Number(key) ? 'active' : (gen.status === 'active' ? 'retired' : gen.status)
  }
  return { ...next, rolled_back_to: Number(key) }
}
