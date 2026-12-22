import { CONTEXT_CACHE_VERSION, CHUNKER_VERSION } from './generations.js'

// Cache de contexto versionado (M26.3). El `.md` lleva un comentario de versión
// en la primera línea; sin ese comentario, el cache es legado y no se usa.

export function cacheHeader({
  contextCacheVersion = CONTEXT_CACHE_VERSION,
  chunkerVersion = CHUNKER_VERSION,
  generation = 1,
} = {}) {
  return `<!-- graphify: context_cache_version=${contextCacheVersion} chunker_version=${chunkerVersion} generation=${generation} -->`
}

export function parseCacheHeader(markdown) {
  const match = /<!--\s*graphify:\s*([^>]*?)-->/.exec(String(markdown ?? ''))
  if (!match) return null
  const out = {}
  for (const part of match[1].trim().split(/\s+/)) {
    const [key, value] = part.split('=')
    if (key && value !== undefined) out[key] = value
  }
  return out
}

// Válido si las tres versiones coinciden con el índice activo y no hay
// reindex pendiente. `header` puede venir del `.md`; `status` del `.status.json`.
export function isCacheValid({ header = null, status = null, activeState = null } = {}) {
  let h = header
  if (typeof h === 'string') h = parseCacheHeader(h)
  if (!h && status) {
    h = {
      context_cache_version: status.context_cache_version,
      chunker_version: status.chunker_version,
      generation: status.generation,
    }
  }
  if (!h) return false
  if (String(h.context_cache_version) !== String(CONTEXT_CACHE_VERSION)) return false
  if (String(h.chunker_version) !== String(CHUNKER_VERSION)) return false
  if (activeState && String(h.generation) !== String(activeState.active_generation ?? 1)) return false
  if (status?.status === 'needs_reindex') return false
  return true
}
