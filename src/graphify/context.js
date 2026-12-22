import chalk from 'chalk'
import { getQueryDepth, queryLevel2, queryLevel3, queryLevel4 } from './taxonomy.js'
import { expandGraphItems } from './graph.js'
import { graphifyHealth } from './health.js'
import { groupLogicalItems, formatContextItems, mergeChunkContents, sectionForChunk, scoreOf, isActiveCoreItem } from './items.js'
import { getChunksByBaseId } from './client.js'
import { legacyCollections } from './generations.js'

function collectionFor(level, collections) {
  if (Number(level) === 4) return collections?.corporate ?? 'harness_corporate'
  if (Number(level) === 3) return collections?.core ?? 'harness_core'
  return collections?.project ?? null
}

function targetFrom(projectIdOrTarget) {
  if (projectIdOrTarget && typeof projectIdOrTarget === 'object' && projectIdOrTarget.collections) {
    return projectIdOrTarget
  }
  const projectId = String(projectIdOrTarget ?? '').trim()
  if (!projectId) return null
  return {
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

function baseIdOf(item) {
  const meta = item?.metadata ?? {}
  if (meta.base_id) return meta.base_id
  if (meta.file) return meta.file
  if (meta.name) return `${meta.name}_${meta.version ?? ''}`
  return null
}

// Una consulta devuelve el chunk más parecido, no todos. Para reconstruir la
// decisión/componente completo se piden todos los chunks del mismo base_id.
async function enrichWithFullArtifacts(rawItems, collections) {
  const errors = []
  const groups = new Map()
  for (const item of rawItems) {
    const meta = item?.metadata ?? {}
    if (meta.related_by === 'graph') continue
    const baseId = baseIdOf(item)
    if (!baseId) continue
    const collection = collectionFor(item.level, collections)
    const key = `${collection}::${levelKey(item.level)}::${baseId}`
    if (!groups.has(key)) groups.set(key, { collection, baseId, level: item.level, items: [] })
    groups.get(key).items.push(item)
  }

  const fullByKey = new Map()
  for (const [key, group] of groups) {
    try {
      const chunks = await getChunksByBaseId(group.collection, group.baseId)
      if (chunks.length > 0) fullByKey.set(key, chunks)
    } catch (err) {
      errors.push({
        code: 'artifact_incomplete',
        message: `No se pudieron recuperar todos los chunks de ${group.baseId}: ${err.message}`,
      })
    }
  }

  const enriched = []
  const emitted = new Set()
  for (const item of rawItems) {
    const meta = item?.metadata ?? {}
    if (meta.related_by === 'graph') {
      enriched.push(item)
      continue
    }
    const baseId = baseIdOf(item)
    if (!baseId) {
      enriched.push(item)
      continue
    }
    const key = `${collectionFor(item.level, collections)}::${levelKey(item.level)}::${baseId}`
    if (emitted.has(key)) continue
    emitted.add(key)
    const group = groups.get(key)
    const chunks = fullByKey.get(key)
    if (!chunks || chunks.length === 0) {
      enriched.push(item)
      continue
    }
    const full = mergeChunkContents(chunks.map(chunk => chunk.content))
    const best = [...group.items].sort((a, b) => (scoreOf(b) ?? -1) - (scoreOf(a) ?? -1))[0] ?? item
    // En proyecto (nivel 2) la unidad útil es la sección, no el documento
    // entero. En core/corporate el artefacto completo suele ser pequeño y se
    // conserva para no perder la decisión/componente.
    const content = Number(item.level) === 2
      ? sectionForChunk(full, best.content)
      : full
    const baseMeta = { ...(chunks[0]?.metadata ?? {}), ...meta }
    delete baseMeta.chunk
    delete baseMeta.chunks
    enriched.push({
      ...best,
      content,
      score: scoreOf(best) ?? scoreOf(item) ?? undefined,
      metadata: {
        ...baseMeta,
        full_chunks: chunks.length,
        full_artifact: Number(item.level) !== 2,
      },
    })
  }
  return { items: enriched, errors }
}

function levelKey(level) {
  return Number(level) || 0
}

// Resultado tipado y sin truncado:
//   ready        consulta ejecutada con resultados completos
//   partial      resultados completos + niveles con error o ítems diferidos
//   empty        consulta ejecutada, cero resultados
//   degraded     Chroma responde, pero falta colección/modelo
//   unavailable  no se pudo consultar
export async function buildGraphifyContextResult(queryText, ticketType, labels = [], projectIdOrTarget = '') {
  const target = targetFrom(projectIdOrTarget)
  if (!target) {
    return {
      status: 'degraded',
      text: '',
      items: [],
      errors: [{ code: 'not_configured', message: 'falta project.graphify_id, project.jira_project o project.name' }],
      sections: 0,
      levels: { 2: 'skipped', 3: 'skipped', 4: 'skipped' },
      missing_levels: [],
    }
  }
  const depth = getQueryDepth(ticketType, labels)
  const rawItems = []
  const errors = []
  const errorKeys = new Set()
  const levels = { 2: 'skipped', 3: 'skipped', 4: 'skipped' }
  const missingLevels = []

  // Si el camino de consulta está caído, no se paga un timeout por categoría.
  const health = await graphifyHealth({ target }).catch(() => null)
  if (health && ['project_mismatch', 'generation_missing', 'collection_mismatch', 'not_configured'].includes(health.reason)) {
    return {
      status: 'degraded',
      text: '',
      items: [],
      errors: [{ code: health.reason, message: health.detail }],
      sections: 0,
      levels,
      missing_levels: [],
    }
  }
  if (health && (health.status === 'unavailable' || health.reason === 'ollama_unavailable')) {
    return {
      status: health.status === 'unavailable' ? 'unavailable' : 'degraded',
      text: '',
      items: [],
      errors: [{ code: health.reason ?? health.status, message: health.detail }],
      sections: 0,
      levels,
      missing_levels: [],
    }
  }

  const recordError = (err) => {
    const code = err?.code ?? 'query_failed'
    const message = err?.message ?? String(err)
    const key = `${code}:${message}`
    if (!errorKeys.has(key)) {
      errorKeys.add(key)
      errors.push({ code, message })
    }
  }

  const attempt = async (level, fn) => {
    try {
      const items = await fn()
      if (level != null && levels[level] !== 'error') {
        levels[level] = (Array.isArray(items) && items.length > 0) ? 'ok' : 'empty'
      }
      return items
    } catch (err) {
      if (level != null) {
        levels[level] = 'error'
        if (!missingLevels.includes(level)) missingLevels.push(level)
      }
      recordError(err)
      return []
    }
  }

  if (depth.includes(4)) {
    rawItems.push(...await attempt(4, () => queryLevel4(queryText)))
  }
  if (depth.includes(3)) {
    const seeds = await attempt(3, () => queryLevel3(queryText, target.collections.core))
    const expanded = await attempt(null, () => expandGraphItems(seeds, { depth: 1, maxNodes: 8 }))
    rawItems.push(...expanded)
  }
  if (depth.includes(2) && target.collections?.project) {
    const categories = ['component', 'decision', 'lesson', 'guideline', 'general']
    let foundAny = false
    let errored = false
    for (const category of categories) {
      try {
        const items = await queryLevel2(queryText, target.collections.project, category)
        if (items.length) {
          foundAny = true
          rawItems.push(...items)
        }
      } catch (err) {
        errored = true
        recordError(err)
      }
    }
    // Índices viejos sin metadata.category: una sola consulta sin filtro.
    if (!foundAny) {
      try {
        const items = await queryLevel2(queryText, target.collections.project, null)
        if (items.length) {
          foundAny = true
          rawItems.push(...items)
        }
      } catch (err) {
        errored = true
        recordError(err)
      }
    }
    levels[2] = foundAny ? 'ok' : (errored ? 'error' : 'empty')
    if (!foundAny && errored && !missingLevels.includes(2)) missingLevels.push(2)
  }

  const activeItems = rawItems.filter(isActiveCoreItem)
  const enriched = await enrichWithFullArtifacts(activeItems, target.collections)
  for (const error of enriched.errors) {
    const key = `${error.code}:${error.message}`
    if (!errorKeys.has(key)) {
      errorKeys.add(key)
      errors.push(error)
    }
  }
  const items = groupLogicalItems(enriched.items)
  let status
  if (items.length > 0) status = errors.length > 0 ? 'partial' : 'ready'
  else if (errors.length === 0) status = 'empty'
  else if (errors.every(error => error.code === 'collection_not_found')) status = 'degraded'
  else status = 'unavailable'

  return {
    status,
    text: formatContextItems(items),
    items,
    errors,
    sections: items.length,
    levels,
    missing_levels: missingLevels,
  }
}

// Compatibilidad: devuelve solo el texto completo. Los llamadores nuevos usan
// buildGraphifyContextResult para presupuestar y diferir sin truncar.
export async function buildGraphifyContext(queryText, ticketType, labels = [], projectIdOrTarget = '') {
  const result = await buildGraphifyContextResult(queryText, ticketType, labels, projectIdOrTarget)
  if (result.status === 'degraded' || result.status === 'unavailable') {
    console.log(chalk.gray(`  [Graphify] ${result.status}: ${result.errors[0]?.message ?? 'sin detalle'}`))
  }
  return result.text
}
