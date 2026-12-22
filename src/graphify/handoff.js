import fsExtra from 'fs-extra'
import { join, dirname } from 'path'
import { buildGraphifyContextResult } from './context.js'
import { collectionInfo } from './health.js'
import { formatContextItems, safeItemFileName } from './items.js'
import { resolveContextBudget, selectContextItems, estimateTokens, filterByRelevance } from './budget.js'
import { readGraphifyState } from './migrationState.js'
import { cacheHeader, isCacheValid } from './contextCache.js'
import { CONTEXT_CACHE_VERSION, CHUNKER_VERSION } from './generations.js'
import { resolveGraphifyTarget } from './target.js'

const { pathExists, readFile, writeFile, ensureDir } = fsExtra

function contextPath(ticketId, cwd) {
  return join(cwd, 'progress', ticketId, 'graphify_context.md')
}

export function graphifyStatusPath(ticketId, cwd = process.cwd()) {
  return join(cwd, 'progress', ticketId, 'graphify_context.status.json')
}

export async function readGraphifyContext(ticketId, cwd = process.cwd()) {
  const file = contextPath(ticketId, cwd)
  if (!await pathExists(file)) return ''
  return readFile(file, 'utf8').catch(() => '')
}

export async function readGraphifyStatus(ticketId, cwd = process.cwd()) {
  const file = graphifyStatusPath(ticketId, cwd)
  if (!await pathExists(file)) return null
  try {
    return JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
  } catch {
    return null
  }
}

function inferStatus(text) {
  const match = String(text ?? '').match(/\[GRAPHIFY CONTEXT(?::\s*([A-Z_]+))?\]/)
  if (!match) return null
  return (match[1] ?? 'READY').toLowerCase()
}

function isTransient(errors) {
  return (errors ?? []).some(error =>
    /timeout|aborted|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|fetch failed|socket hang up/i
      .test(`${error.code ?? ''} ${error.message ?? ''}`)
  )
}

function isRepairablePartial(result) {
  if (result?.status !== 'partial') return false
  return (result.errors ?? []).some(error =>
    error.code === 'collection_not_found' ||
    /timeout|aborted|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|fetch failed|socket hang up/i
      .test(`${error.code ?? ''} ${error.message ?? ''}`)
  )
}

function statusOnlyText(status, errors = []) {
  const detail = errors
    .map(error => `${error.code ?? 'error'}: ${error.message ?? 'sin detalle'}`)
    .join('; ')
  if (status === 'empty') {
    return '## [GRAPHIFY CONTEXT: EMPTY]\n\nConsulta ejecutada; sin resultados relevantes.\n'
  }
  if (status === 'partial') {
    return '## [GRAPHIFY CONTEXT: PARTIAL]\n\n' +
      'Ningún ítem entró completo en el presupuesto inline. Abajo está el índice de diferidos: leelos con `Read` antes de decidir.\n\n' +
      (detail ? `Motivo: ${detail}\n` : '')
  }
  const label = status === 'degraded' ? 'DEGRADED' : 'UNAVAILABLE'
  return `## [GRAPHIFY CONTEXT: ${label}]\n\n` +
    'Graphify no pudo verificar el contexto. Esto **no** significa "sin contexto".\n\n' +
    `Motivo: ${detail || 'sin detalle'}\n`
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function deferRootFor(cwd, ticketId, budget) {
  const configured = String(budget.defer_dir ?? '.harness/graphify')
    .replace(/<ticket>/g, ticketId)
    .replace(/\{ticket\}/g, ticketId)
  const hasTicket = /<ticket>|\{ticket\}/.test(String(budget.defer_dir ?? ''))
  return hasTicket ? join(cwd, configured) : join(cwd, configured, ticketId)
}

async function writeDeferredItems(cwd, ticketId, deferred, budget) {
  if (!deferred.length) return []
  const root = deferRootFor(cwd, ticketId, budget)
  const written = []
  const used = new Set()
  for (const { item, reason } of deferred) {
    const level = Number(item.level ?? 0) || 0
    const dir = join(root, `level-${level}`)
    await ensureDir(dir)
    const base = safeItemFileName(item.id)
    let name = `${base}.md`
    let n = 2
    while (used.has(join(dir, name))) name = `${base}-${n++}.md`
    used.add(join(dir, name))
    const file = join(dir, name)
    const meta = item.metadata ?? {}
    const header = [
      `<!-- graphify: level=${level} id=${JSON.stringify(item.id)} category=${JSON.stringify(meta.category ?? '')} -->`,
      `# ${meta.name ?? item.id}`,
      '',
      item.content.trim(),
      '',
    ].join('\n')
    await writeFile(file, header, 'utf8')
    written.push({
      id: item.id,
      level,
      category: meta.category ?? null,
      chars: item.content.length,
      tokens: estimateTokens(item.content),
      reason,
      path: file.replace(/\\/g, '/').replace(`${cwd.replace(/\\/g, '/')}/`, ''),
    })
  }
  return written
}

function deferredSection(deferred) {
  if (!deferred.length) return ''
  const lines = deferred.map(entry =>
    `- ${entry.id}${entry.category ? ` [${entry.category}]` : ''} → \`${entry.path}\``
  )
  return `### Contexto diferido (leer completo antes de decidir)\n\n` +
    `Estos artefactos no entraron completos en el prompt. Leelos completos con \`Read\` antes de evaluarlos; no asumas que están incompletos.\n\n` +
    `${lines.join('\n')}`
}

async function ensureProjectCollection({ target, cwd, ensureOnStart = false }) {
  if (!target?.projectId || !target?.collections?.project) return { attempted: false, indexed: false }
  if (!['ready', 'legacy'].includes(target.status)) return { attempted: false, indexed: false, target }
  const info = await collectionInfo(target).catch(() => null)
  if (!info || info.exists) return { attempted: false, indexed: false, info }
  // Reconstruimos si ya hay un índice previo. Un repo sin índice solo se
  // indexa automáticamente con `graphify.ensure_on_start=true`.
  if (!ensureOnStart && !await pathExists(join(cwd, '.harness', 'graphify-index.json'))) {
    return { attempted: false, indexed: false, info }
  }
  try {
    const { indexProject } = await import('./indexer.js')
    await indexProject(2, cwd)
    return { attempted: true, indexed: true }
  } catch {
    return { attempted: true, indexed: false }
  }
}

// Construye el contexto una sola vez, aplica presupuesto y difiere a disco lo
// que no entra completo. Nunca recorta un ítem lógico.
export async function ensureGraphifyContextResult({
  ticketId,
  cwd = process.cwd(),
  queryText = '',
  ticketType = 'task',
  labels = [],
  projectId = '',
  config = null,
  target = null,
  refresh = false,
  enabled = true,
  contextConfig = {},
  ensureOnStart = false,
  maxAttempts = 3,
} = {}) {
  if (enabled === false) {
    return { status: 'disabled', text: '', attempts: 0, cached: false, errors: [], items: [], deferred: [] }
  }

  const indexState = await readGraphifyState(cwd).catch(() => null)
  const resolved = target ?? await resolveGraphifyTarget({
    cwd,
    config: config ?? (projectId ? { project: { jira_project: projectId } } : {}),
    state: indexState,
  }).catch(() => null)
  const budget = resolveContextBudget(contextConfig)
  const file = contextPath(ticketId, cwd)

  if (!refresh && await pathExists(file)) {
    const cachedStatus = await readGraphifyStatus(ticketId, cwd)
    const status = cachedStatus?.status ?? inferStatus(await readFile(file, 'utf8').catch(() => ''))
    const deferred = cachedStatus?.deferred ?? []
    const missing = []
    for (const entry of deferred) {
      if (!await pathExists(join(cwd, entry.path))) missing.push(entry.path)
    }
    const cacheUsable = ['ready', 'empty'].includes(status) || (status === 'partial' && missing.length === 0)
    // Cache versionado (M26.3): un cache sin versiones o de otra generación no
    // se reutiliza aunque el status diga ready.
    if (cacheUsable && isCacheValid({ status: cachedStatus, activeState: indexState })) {
      return {
        status,
        text: await readFile(file, 'utf8').catch(() => ''),
        attempts: 0,
        cached: true,
        errors: cachedStatus?.errors ?? [],
        items: [],
        deferred,
        budget,
      }
    }
    // degraded/unavailable, pack incompleto o cache inválido: se regenera.
  }

  if (enabled !== false) {
    await ensureProjectCollection({ target: resolved, cwd, ensureOnStart }).catch(() => null)
  }

  let result = null
  let attempts = 0
  for (let i = 0; i < Math.max(1, maxAttempts); i++) {
    attempts++
    result = await buildGraphifyContextResult(
      queryText || ticketId,
      ticketType,
      labels,
      resolved
    )
    if (result.status === 'ready' || result.status === 'empty') break
    // `partial` con colección faltante o error transitorio no es terminal:
    // un mapa incompleto no debe consolidarse como contexto suficiente.
    if (result.status === 'partial' && !isRepairablePartial(result)) break
    if (!isTransient(result.errors) && !isRepairablePartial(result)) break
    if (i === maxAttempts - 1) break
    await sleep(300 * (i + 1))
  }

  const rawItems = result.items ?? []
  const retrievedByLevel = {}
  for (const item of rawItems) {
    const level = Number(item.level) || 0
    retrievedByLevel[level] = (retrievedByLevel[level] ?? 0) + 1
  }
  const relevant = filterByRelevance(rawItems, budget)
  const relevantSet = new Set(relevant)
  const filteredOut = rawItems.filter(item => !relevantSet.has(item)).map(item => {
    const score = Number(item.score)
    return {
      id: item.id,
      level: item.level,
      category: item.metadata?.category ?? null,
      score: Number.isFinite(score) ? score : null,
      provenance: item.metadata?.related_by === 'graph' ? 'graph' : 'query',
      reason: Number.isFinite(score) ? 'relevance_below_threshold' : 'missing_score',
    }
  })
  const selection = selectContextItems(relevant, budget)
  const includedByLevel = {}
  for (const item of selection.included) {
    const level = Number(item.level) || 0
    includedByLevel[level] = (includedByLevel[level] ?? 0) + 1
  }
  const deferred = await writeDeferredItems(cwd, ticketId, selection.deferred, budget)

  let status = result.status
  if (['ready', 'partial', 'empty'].includes(status)) {
    status = selection.included.length === 0 && deferred.length === 0
      ? (status === 'empty' ? 'empty' : 'degraded')
      : (deferred.length > 0 || status === 'partial' ? 'partial' : 'ready')
  }

  const includedText = formatContextItems(selection.included)
  const baseText = includedText
    ? includedText.replace('## [GRAPHIFY CONTEXT]', `## [GRAPHIFY CONTEXT: ${status.toUpperCase()}]`)
    : statusOnlyText(status, result.errors)
  const missingLine = (result.missing_levels ?? []).length > 0
    ? `Falta nivel Graphify: ${result.missing_levels.join(', ')}.`
    : ''
  const bodyText = [baseText.trimEnd(), missingLine, deferredSection(deferred)].filter(Boolean).join('\n\n') + '\n'
  const header = cacheHeader({ generation: resolved?.generation ?? indexState?.active_generation ?? 1 })
  const text = `${header}\n${bodyText}`

  await ensureDir(dirname(file))
  await writeFile(file, text, 'utf8')

  const statusArtifact = {
    context_cache_version: CONTEXT_CACHE_VERSION,
    chunker_version: CHUNKER_VERSION,
    generation: resolved?.generation ?? indexState?.active_generation ?? 1,
    project_id: resolved?.projectId ?? null,
    collection: resolved?.collections?.project ?? null,
    status,
    levels: result.levels ?? null,
    levels_consumed: includedByLevel,
    retrieved_by_level: retrievedByLevel,
    filtered_out: filteredOut,
    missing_levels: result.missing_levels ?? [],
    attempts,
    checked_at: new Date().toISOString(),
    errors: result.errors ?? [],
    budget,
    included: selection.included.map(item => ({
      id: item.id,
      level: item.level,
      category: item.metadata?.category ?? null,
      chars: item.content.length,
      tokens: estimateTokens(item.content),
      score: Number.isFinite(Number(item.score)) ? Number(item.score) : null,
      provenance: item.metadata?.related_by === 'graph' ? 'graph' : 'query',
      seed: item.metadata?.seed_id ?? null,
      seed_score: Number.isFinite(Number(item.metadata?.seed_score)) ? Number(item.metadata.seed_score) : null,
    })),
    deferred,
    totals: {
      items: selection.included.length + deferred.length,
      included: selection.included.length,
      deferred: deferred.length,
      chars: selection.totals.chars,
      tokens: selection.totals.tokens,
    },
  }
  await writeFile(
    graphifyStatusPath(ticketId, cwd),
    JSON.stringify(statusArtifact, null, 2) + '\n',
    'utf8'
  ).catch(() => {})

  return {
    ...result,
    status,
    text,
    attempts,
    cached: false,
    items: result.items ?? [],
    deferred,
    budget,
  }
}

// Compatibilidad: devuelve solo el texto (incluye estado e índice de diferidos).
export async function ensureGraphifyContext(options = {}) {
  const result = await ensureGraphifyContextResult(options)
  return result.text
}

// Añade el contexto cacheado a progress/current.md sin duplicarlo. Se inyecta
// también el estado EMPTY/DEGRADED/UNAVAILABLE y el índice de diferidos: el
// agente debe saber qué leyó completo y qué le falta leer.
export async function appendGraphifyContextToCurrent(ticketId, cwd = process.cwd()) {
  const ctx = await readGraphifyContext(ticketId, cwd)
  if (!ctx.trim()) return false
  const { readCurrent, writeCurrent } = await import('../state/progress.js')
  const current = await readCurrent(cwd) ?? ''
  if (/\[GRAPHIFY CONTEXT/.test(current)) return false
  await writeCurrent(current + '\n\n' + ctx.trim() + '\n', cwd)
  return true
}
