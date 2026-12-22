import fsExtra from 'fs-extra'
import { join } from 'path'
import { listCoreArtifacts } from '../graphify/core.js'
import { getChromaClient } from '../graphify/client.js'
import { readGraphifyState } from '../graphify/migrationState.js'
import { resolveCollections } from '../graphify/generations.js'

const { pathExists, readFile, writeFile } = fsExtra
const CORE_COLLECTION = 'harness_core'
const VALID_STATUS = new Set(['active', 'superseded', 'retired', 'orphan', 'unknown'])

function arraysOf(result) {
  const ids = Array.isArray(result?.ids?.[0]) ? result.ids[0] : (result?.ids ?? [])
  const metas = Array.isArray(result?.metadatas?.[0]) ? result.metadatas[0] : (result?.metadatas ?? [])
  return { ids, metas }
}

export function buildCoreMetaIndex(artifacts = []) {
  const exact = new Map()
  const byNameVersion = new Map()
  for (const artifact of artifacts) {
    const entry = {
      status: String(artifact.status ?? 'unknown'),
      name: artifact.name,
      category: artifact.category,
      version: artifact.version,
      applies_to: artifact.applies_to ?? null,
      source: artifact.source ?? null,
      source_version: artifact.source_version ?? null,
      ticket_origin: artifact.ticket_origin ?? null,
    }
    const key = `${entry.category}:${entry.name}:${entry.version}`
    exact.set(key, entry)
    const nv = `${entry.name}:${entry.version}`
    if (!byNameVersion.has(nv)) byNameVersion.set(nv, [])
    byNameVersion.get(nv).push(entry)
  }
  return { exact, byNameVersion }
}

// Puro: calcula los updates de metadata de los chunks del core contra el disco.
// `chunks` = [{ id, metadata }], `artifacts` = salida de listCoreArtifacts().
export function planCoreMetadataRepair({ chunks = [], artifacts = [] } = {}) {
  const { exact, byNameVersion } = buildCoreMetaIndex(artifacts)
  const updates = []
  const stats = { total: chunks.length, missing_status: 0, orphans: 0, matched: 0, updates: 0 }

  for (const chunk of chunks) {
    const meta = chunk?.metadata ?? {}
    const status = String(meta.status ?? '').trim()
    if (!VALID_STATUS.has(status)) stats.missing_status++

    const name = String(meta.name ?? '').trim()
    const version = String(meta.version ?? '').trim()
    const category = String(meta.category ?? '').trim()
    let disk = null
    if (name && version) {
      if (category) disk = exact.get(`${category}:${name}:${version}`) ?? null
      if (!disk) {
        const candidates = byNameVersion.get(`${name}:${version}`) ?? []
        if (candidates.length === 1) disk = candidates[0]
      }
    }

    let next
    if (disk) {
      stats.matched++
      next = { ...meta }
      if (meta.status !== disk.status) next.status = disk.status
      if (!meta.name) next.name = disk.name
      if (!meta.category) next.category = disk.category
      if (!meta.version) next.version = disk.version
      for (const field of ['applies_to', 'source', 'source_version', 'ticket_origin']) {
        if (disk[field] != null && meta[field] == null) next[field] = disk[field]
      }
      if (next.orphan_reason) delete next.orphan_reason
    } else {
      stats.orphans++
      next = { ...meta, status: 'orphan', orphan_reason: 'not_found_on_disk' }
    }

    const changed = Object.keys(next).some(key => next[key] !== meta[key])
    if (changed) {
      stats.updates++
      updates.push({ id: chunk.id, metadata: next })
    }
  }
  return { updates, stats }
}

async function readCoreChunks() {
  let col
  try {
    const client = await getChromaClient()
    col = await client.getCollection({ name: CORE_COLLECTION })
  } catch {
    return null
  }
  const result = await col.get({ include: ['metadatas'] }).catch(() => null)
  if (!result) return null
  const { ids, metas } = arraysOf(result)
  return ids.map((id, index) => ({ id, metadata: metas[index] ?? {} }))
}

async function readDiskArtifacts() {
  return listCoreArtifacts({}).catch(() => [])
}

async function readProjectLegacy(cwd = process.cwd()) {
  const state = await readGraphifyState(cwd).catch(() => null)
  if (!state) return null
  const projectId = state.project ?? null
  const collections = resolveCollections(state, projectId)
  const name = collections?.project ?? null
  if (!name) return null
  try {
    const client = await getChromaClient()
    const col = await client.getCollection({ name })
    const result = await col.get({ limit: 40, include: ['metadatas'] })
    const { metas } = arraysOf(result)
    if (metas.length === 0) return { name, legacy: false, missing: 0, generation: collections.generation }
    const missing = metas.filter(meta =>
      !String(meta?.category ?? '').trim() || !String(meta?.base_id ?? meta?.file ?? '').trim()
    ).length
    const legacyName = /^project_/i.test(name) && !/__gen\d+$/i.test(name)
    return {
      name,
      legacy: legacyName || missing > 0,
      missing,
      generation: collections.generation,
    }
  } catch {
    return null
  }
}

export async function repairLegacyProjectCollection({ cwd = process.cwd() } = {}) {
  const project = await readProjectLegacy(cwd)
  if (!project?.legacy) return { available: Boolean(project), reindexed: false, project }
  const { indexProject } = await import('../graphify/indexer.js')
  await indexProject(2, cwd, { reindex: true })
  return { available: true, reindexed: true, project }
}

async function recordRepair(cwd, updated) {
  const stateFile = join(cwd, '.harness', 'graphify-index.json')
  if (!await pathExists(stateFile)) return
  try {
    const state = JSON.parse((await readFile(stateFile, 'utf8')).replace(/^\uFEFF/, ''))
    state.metadata_version = 2
    state.legacy_metadata_repaired_at = new Date().toISOString()
    state.legacy_metadata_updated = updated
    await writeFile(stateFile, JSON.stringify(state, null, 2) + '\n', 'utf8')
  } catch { /* best-effort */ }
}

export async function repairLegacyCoreMetadata({ cwd = process.cwd() } = {}) {
  const chunks = await readCoreChunks()
  if (!chunks) return { available: false, updated: 0 }
  const artifacts = await readDiskArtifacts()
  const plan = planCoreMetadataRepair({ chunks, artifacts })
  if (plan.updates.length === 0) return { available: true, updated: 0, stats: plan.stats }
  const client = await getChromaClient()
  const col = await client.getCollection({ name: CORE_COLLECTION })
  const batchSize = 200
  for (let i = 0; i < plan.updates.length; i += batchSize) {
    const batch = plan.updates.slice(i, i + batchSize)
    await col.update({
      ids: batch.map(item => item.id),
      metadatas: batch.map(item => item.metadata),
    })
  }
  await recordRepair(cwd, plan.updates.length)
  // No se borra nada automáticamente: los huérfanos quedan marcados y el
  // borrado explícito es `graphify-index --prune` (que preserva todo lo que
  // existe en disco).
  return { available: true, updated: plan.updates.length, stats: plan.stats }
}

export const graphifyLegacyMetadata = {
  id: 'graphify-legacy-metadata',
  reversible: false,

  async detect(cwd = process.cwd()) {
    const chunks = await readCoreChunks()
    let coreLegacy = false
    if (chunks) {
      const artifacts = await readDiskArtifacts()
      coreLegacy = planCoreMetadataRepair({ chunks, artifacts }).updates.length > 0
    }
    const project = await readProjectLegacy(cwd).catch(() => null)
    return coreLegacy || project?.legacy === true
  },

  async plan(cwd = process.cwd()) {
    const chunks = await readCoreChunks()
    const project = await readProjectLegacy(cwd).catch(() => null)
    if (!chunks && !project?.legacy) {
      return { actions: [], warnings: ['Graphify/Chroma no disponible; no hay metadata legacy que reparar'], stats: null }
    }
    const artifacts = chunks ? await readDiskArtifacts() : []
    const repair = chunks ? planCoreMetadataRepair({ chunks, artifacts }) : { updates: [], stats: null }
    const actions = []
    if (repair.updates.length > 0) {
      actions.push(`reparar metadata de ${repair.updates.length} chunk(s) del core desde ~/.harness_core (status/name/category/version)`)
    }
    if (project?.legacy) {
      actions.push(`reindexar colección de proyecto legacy ${project.name} en una generación nueva con metadata completa`)
    }
    const warnings = repair.stats?.orphans > 0
      ? [`${repair.stats.orphans} chunk(s) sin artefacto en disco se marcarán status=orphan`]
      : []
    return { actions, warnings, stats: repair.stats, project }
  },

  async apply(cwd = process.cwd()) {
    const core = await repairLegacyCoreMetadata({ cwd })
    let project = { reindexed: false }
    try {
      project = await repairLegacyProjectCollection({ cwd })
    } catch (err) {
      project = { reindexed: false, error: err.message }
    }
    const updated = core.updated ?? 0
    return {
      applied: updated > 0 || project.reindexed === true,
      updated,
      stats: core.stats ?? null,
      project,
    }
  },

  async verify(cwd = process.cwd()) {
    const chunks = await readCoreChunks()
    if (chunks) {
      const artifacts = await readDiskArtifacts()
      if (planCoreMetadataRepair({ chunks, artifacts }).updates.length > 0) return false
    }
    const project = await readProjectLegacy(cwd).catch(() => null)
    return !project?.legacy
  },
}
