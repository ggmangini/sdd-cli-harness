import { loadGlobalConfig } from '../config/global.js'
import { pingChroma, getChromaClient } from './client.js'
import { legacyCollections } from './generations.js'
import { resolveGraphifyTarget } from './target.js'

// ─── Health real de Graphify ────────────────────────────────────────────────
// Un heartbeat de Chroma no prueba que una consulta pueda ejecutarse: faltan
// Ollama, el modelo de embeddings y la colección del proyecto. Este módulo
// separa los componentes para no reportar "activo" en falso.

const TIMEOUT_MS = 3000

async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    return await fetch(url, { ...options, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

export async function pingOllama() {
  const config = await loadGlobalConfig()
  const model = config.graphify?.embedding_model
  try {
    const res = await fetchWithTimeout(`${config.graphify.ollama_url}/api/tags`)
    if (!res.ok) return { ok: false, reason: `HTTP ${res.status}`, model }
    const data = await res.json().catch(() => ({}))
    const names = (data.models ?? []).map(m => String(m.name ?? ''))
    if (!model) return { ok: true, model: null, models: names }
    const present = names.some(name => name === model || name.startsWith(`${model}:`))
    return {
      ok: present,
      model,
      models: names,
      reason: present ? null : `modelo ${model} no instalado`,
    }
  } catch (err) {
    return { ok: false, model, reason: err?.name === 'AbortError' ? 'timeout' : err.message }
  }
}

export async function collectionInfo(collectionName) {
  const name = typeof collectionName === 'object'
    ? collectionName?.collections?.project ?? null
    : String(collectionName ?? '').trim() || null
  if (!name) return { name: null, exists: false, count: 0, reason: 'not_configured' }
  try {
    const client = await getChromaClient()
    const col = await client.getCollection({ name })
    const count = await col.count().catch(() => 0)
    return { name, exists: true, count }
  } catch {
    return { name, exists: false, count: 0 }
  }
}

// status: ready | empty | degraded | unavailable | disabled | not_indexed | not_configured
export async function graphifyHealth({
  projectId = '',
  config = null,
  state = undefined,
  target = null,
  enabled = true,
} = {}) {
  if (enabled === false) {
    return {
      status: 'disabled',
      detail: 'deshabilitado en harness.config.json',
      components: { enabled: false },
    }
  }

  let resolved = target
  if (!resolved && config) {
    resolved = await resolveGraphifyTarget({ config, state }).catch(() => null)
  }
  if (!resolved && projectId) {
    resolved = {
      projectId,
      projectSource: 'projectId',
      stateProject: null,
      stateMatches: true,
      generation: 1,
      collections: legacyCollections(projectId),
      status: 'legacy',
      warnings: [],
    }
  }
  if (!resolved?.projectId) {
    return {
      status: 'not_configured',
      detail: 'falta project.graphify_id, project.jira_project o project.name',
      reason: 'not_configured',
      components: { chroma: null, ollama: null, collection: null },
    }
  }
  if (['project_mismatch', 'generation_missing', 'collection_mismatch'].includes(resolved.status)) {
    return {
      status: 'degraded',
      detail: resolved.warnings?.[0] ?? resolved.status,
      reason: resolved.status,
      projectId: resolved.projectId,
      generation: resolved.generation,
      components: { chroma: null, ollama: null, collection: null },
    }
  }

  const chroma = await pingChroma()
  if (!chroma) {
    return {
      status: 'unavailable',
      detail: 'Chroma no responde',
      reason: 'chroma_unavailable',
      projectId: resolved.projectId,
      generation: resolved.generation,
      components: { chroma: false, ollama: null, collection: null },
    }
  }

  const ollama = await pingOllama()
  if (!ollama.ok) {
    return {
      status: 'degraded',
      detail: `Ollama: ${ollama.reason ?? 'no disponible'}`,
      reason: 'ollama_unavailable',
      projectId: resolved.projectId,
      generation: resolved.generation,
      components: { chroma: true, ollama: false, collection: null },
    }
  }

  const collection = await collectionInfo(resolved)
  if (!collection.exists) {
    return {
      status: 'degraded',
      detail: `falta la colección ${collection.name}`,
      reason: 'collection_not_found',
      projectId: resolved.projectId,
      generation: resolved.generation,
      collection: collection.name,
      components: { chroma: true, ollama: true, collection: false, count: 0 },
    }
  }
  if (collection.count === 0) {
    return {
      status: 'not_indexed',
      detail: `${collection.name} existe pero está vacía`,
      reason: 'not_indexed',
      projectId: resolved.projectId,
      generation: resolved.generation,
      collection: collection.name,
      components: { chroma: true, ollama: true, collection: true, count: 0 },
    }
  }

  return {
    status: 'ready',
    detail: `${collection.count} documento(s) en ${collection.name}`,
    projectId: resolved.projectId,
    generation: resolved.generation,
    collection: collection.name,
    components: { chroma: true, ollama: true, collection: true, count: collection.count },
  }
}

export function formatGraphifyHealth(health) {
  const icon = health.status === 'ready'
    ? 'OK'
    : health.status === 'disabled'
      ? 'OFF'
      : health.status === 'not_configured'
        ? 'NO CONFIG'
        : health.status === 'not_indexed'
          ? 'VACÍO'
          : 'DEGRADADO'
  return `${icon} ${health.status} — ${health.detail}`
}
