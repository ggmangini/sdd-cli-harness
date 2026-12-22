import { ChromaClient } from 'chromadb'
import { loadGlobalConfig } from '../config/global.js'
import { chunkText } from './chunk.js'

export async function getChromaClient() {
  const config = await loadGlobalConfig()
  return new ChromaClient({ path: `http://${config.chromadb.host}:${config.chromadb.port}` })
}

export async function embedText(text) {
  const config = await loadGlobalConfig()
  const timeoutMs = Math.max(1000, Number(
    process.env.HARNESS_EMBEDDING_TIMEOUT_MS ?? config.graphify?.embedding_timeout_ms ?? 30000
  ) || 30000)
  let lastErr = null
  for (let attempt = 1; attempt <= 3; attempt++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    let res
    try {
      res = await fetch(`${config.graphify.ollama_url}/api/embeddings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: config.graphify.embedding_model, prompt: text }),
        signal: controller.signal,
      })
    } catch (err) {
      lastErr = err
      const retryable = err?.name === 'AbortError' ||
        /aborted|abort|timeout|ECONNREFUSED|ECONNRESET|ETIMEDOUT|fetch failed/i.test(String(err?.message ?? ''))
      if (!retryable || attempt === 3) throw err
      await new Promise(resolve => setTimeout(resolve, 300 * attempt))
      continue
    } finally {
      clearTimeout(timer)
    }
    if (!res.ok) throw new Error(`Ollama embedding failed: ${res.status}`)
    const data = await res.json()
    return data.embedding
  }
  throw lastErr ?? new Error('Ollama embedding failed')
}

export function queryErrorCode(message) {
  return /not found|could not be found|does not exist|no such collection|collection.*(missing|not exist)/i.test(String(message ?? ''))
    ? 'collection_not_found'
    : 'query_failed'
}

export class GraphifyQueryError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'GraphifyQueryError'
    this.code = code ?? 'query_failed'
  }
}

export function projectCollectionName(projectId) {
  const id = String(projectId ?? '').trim() || 'default'
  return `project_${id.replace(/[^a-z0-9]/gi, '_').toLowerCase()}`
}

export async function collectionExists(collectionName) {
  try {
    const client = await getChromaClient()
    await client.getCollection({ name: collectionName })
    return true
  } catch {
    return false
  }
}

export async function queryCollection(collectionName, queryText, nResults = 5, where = undefined) {
  try {
    const client = await getChromaClient()
    // Resolver la colección ANTES de embeber: si no existe o Chroma está
    // caído, no se paga el timeout de Ollama por cada categoría.
    const col = await client.getCollection({ name: collectionName })
    const embed = await embedText(queryText)
    const params = { queryEmbeddings: [embed], nResults }
    if (where) params.where = where
    return col.query(params)
  } catch (err) {
    // No silenciar: "no hay resultados" y "el nivel está caído" son estados
    // distintos. Una colección inexistente tiene su propio código.
    const code = queryErrorCode(err.message)
    if (process.env.HARNESS_DEBUG) {
      console.error(`[Graphify] ${code} en "${collectionName}": ${err.message}`)
    }
    return { documents: [[]], metadatas: [[]], error: { code, message: err.message } }
  }
}

export async function addToCollection(collectionName, id, text, metadata = {}) {
  const client = await getChromaClient()
  const embed  = await embedText(text)
  let col
  try { col = await client.getCollection({ name: collectionName }) }
  catch { col = await client.createCollection({ name: collectionName }) }
  // upsert: reindexar el mismo path debe actualizar, no fallar por id duplicado.
  if (typeof col.upsert === 'function') {
    await col.upsert({ ids: [id], embeddings: [embed], documents: [text], metadatas: [metadata] })
  } else {
    await col.add({ ids: [id], embeddings: [embed], documents: [text], metadatas: [metadata] })
  }
}

// Indexa un texto largo por chunks y marca el origen. Borra chunks viejos del
// mismo base_id para que una ficha que se acorta no deje fragmentos huérfanos.
// Purga entradas que ya no pertenecen al conjunto indexado. Cubre dos casos:
// 1) archivos que dejaron de ser indexables (p. ej. tooling excluido);
// 2) ids legacy sin chunk (`archivo`) reemplazados por `archivo#0`.
export function staleCollectionIds(ids = [], metas = [], keepBaseIds = new Set(), {
  preserveLegacy = false,
} = {}) {
  const stale = []
  for (let i = 0; i < ids.length; i++) {
    const id = String(ids[i])
    const meta = metas[i] ?? {}
    const base = meta.base_id ?? id.replace(/#\d+$/, '')
    const legacy = !id.includes('#') && !meta.base_id
    if (legacy) {
      // En proyecto, un id legacy (`archivo`) se reemplaza por `archivo#0`;
      // en core puede ser un artefacto real en disco (`name_v1`): se preserva
      // si preserveLegacy y su base está en el conjunto.
      if (!preserveLegacy || !keepBaseIds.has(base)) stale.push(id)
      continue
    }
    if (!keepBaseIds.has(base)) stale.push(id)
  }
  return stale
}

export async function deleteCollectionIds(collectionName, ids = []) {
  if (!Array.isArray(ids) || ids.length === 0) return 0
  try {
    const client = await getChromaClient()
    const col = await client.getCollection({ name: collectionName })
    await col.delete({ ids })
    return ids.length
  } catch {
    return 0
  }
}

export async function pruneCollection(collectionName, {
  where = undefined,
  keepBaseIds = new Set(),
  preserveLegacy = false,
} = {}) {
  let col
  try {
    const client = await getChromaClient()
    col = await client.getCollection({ name: collectionName })
  } catch {
    return { deleted: 0 }
  }
  try {
    const result = await col.get({ where, include: ['metadatas'] })
    const ids = result.ids ?? []
    const metas = result.metadatas ?? []
    const stale = staleCollectionIds(ids, metas, keepBaseIds, { preserveLegacy })
    if (stale.length > 0) await col.delete({ ids: stale })
    return { deleted: stale.length }
  } catch {
    return { deleted: 0 }
  }
}

export async function updateCollectionMetadataByBaseId(collectionName, baseId, patch = {}) {
  try {
    const client = await getChromaClient()
    const col = await client.getCollection({ name: collectionName })
    const result = await col.get({ where: { base_id: baseId }, include: ['metadatas'] })
    const ids = Array.isArray(result?.ids?.[0]) ? result.ids[0] : (result?.ids ?? [])
    const metas = Array.isArray(result?.metadatas?.[0]) ? result.metadatas[0] : (result?.metadatas ?? [])
    if (!Array.isArray(ids) || ids.length === 0) return 0
    await col.update({
      ids,
      metadatas: ids.map((_, index) => ({ ...(metas[index] ?? {}), ...patch })),
    })
    return ids.length
  } catch {
    return 0
  }
}

export async function addChunksToCollection(collectionName, baseId, text, metadata = {}, options = {}) {
  const chunks = chunkText(text, options)
  if (chunks.length === 0) return 0
  try {
    const client = await getChromaClient()
    const col = await client.getCollection({ name: collectionName }).catch(() => null)
    if (col?.delete) await col.delete({ where: { base_id: baseId } }).catch(() => {})
  } catch { /* si no existe, addToCollection la crea */ }

  for (let i = 0; i < chunks.length; i++) {
    await addToCollection(collectionName, `${baseId}#${i}`, chunks[i], {
      ...metadata,
      base_id: baseId,
      chunk: i,
      chunks: chunks.length,
    })
  }
  return chunks.length
}

// Todos los chunks de una colección (para verificar una generación staging
// antes de activarla, M17.4).
export async function getCollectionChunks(collectionName) {
  const client = await getChromaClient()
  const col = await client.getCollection({ name: collectionName })
  const result = await col.get({ include: ['metadatas'] })
  const ids = Array.isArray(result?.ids?.[0]) ? result.ids[0] : (result?.ids ?? [])
  const metas = Array.isArray(result?.metadatas?.[0]) ? result.metadatas[0] : (result?.metadatas ?? [])
  return metas.map((meta, index) => ({
    id: ids[index] ?? null,
    base_id: meta?.base_id ?? null,
    chunk: Number(meta?.chunk ?? 0),
    metadata: meta ?? {},
  }))
}

// Recupera TODOS los chunks de un artefacto. Una consulta semántica devuelve
// el chunk más parecido, no necesariamente el primero: sin esto, el agente
// recibiría una decisión empezando por la mitad.
export async function getChunksByBaseId(collectionName, baseId) {
  if (!baseId) return []
  const client = await getChromaClient()
  const col = await client.getCollection({ name: collectionName })
  const result = await col.get({
    where: { base_id: baseId },
    include: ['documents', 'metadatas'],
  })
  const documents = Array.isArray(result?.documents?.[0])
    ? result.documents[0]
    : (result?.documents ?? [])
  const metadatas = Array.isArray(result?.metadatas?.[0])
    ? result.metadatas[0]
    : (result?.metadatas ?? [])
  return documents
    .map((content, index) => ({
      content: String(content ?? ''),
      metadata: metadatas[index] ?? {},
    }))
    .filter(item => item.content)
    .sort((a, b) => Number(a.metadata?.chunk ?? 0) - Number(b.metadata?.chunk ?? 0))
}

export async function pingChroma() {
  try {
    const client = await getChromaClient()
    await client.heartbeat()
    return true
  } catch { return false }
}
