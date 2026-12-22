import { createHash } from 'crypto'

// Agrupa chunks en artefactos lógicos. Un ítem lógico es una decisión,
// componente, patrón, lección o guía; nunca un chunk suelto.

export function scoreOf(item) {
  const n = Number(item?.score)
  return Number.isFinite(n) ? n : null
}

// Recorta el artefacto completo a la sección que contiene el chunk que la
// consulta consideró relevante. Si no hay encabezados o no se encuentra el
// chunk, devuelve el contenido completo (nunca inventa un corte).
export function sectionForChunk(content, needle) {
  const full = String(content ?? '')
  const text = String(needle ?? '').trim()
  if (!full || !text) return full
  const at = full.indexOf(text)
  if (at < 0) return full
  const headings = [...full.matchAll(/^#{1,6}\s+.+$/gm)].map(match => match.index)
  let start = 0
  for (const index of headings) {
    if (index <= at) start = index
    else break
  }
  const next = headings.find(index => index > at)
  const end = next ?? full.length
  const section = full.slice(start, end).trim()
  return section || full
}

function chunkIndex(item) {
  const value = item?.metadata?.chunk
  const n = Number(value)
  return Number.isInteger(n) ? n : null
}

function isFullArtifact(item) {
  const meta = item?.metadata ?? {}
  if (meta.related_by === 'graph') return true
  if (meta.full_artifact === true) return true
  return chunkIndex(item) === null
}

function logicalKey(item, level) {
  const meta = item?.metadata ?? {}
  if (meta.base_id) return `${level}:${meta.base_id}`
  if (meta.file) return `${level}:${meta.file}`
  if (meta.name) {
    return `${level}:${meta.category ?? 'item'}:${meta.name}@${meta.version ?? ''}`
  }
  const hash = createHash('sha256').update(String(item?.content ?? '')).digest('hex').slice(0, 16)
  return `${level}:anon:${hash}`
}

export function mergeChunkContents(parts, overlap = 200) {
  let out = ''
  for (const part of parts) {
    if (!out) {
      out = part
      continue
    }
    const max = Math.min(overlap, out.length, part.length)
    let k = max
    while (k > 0 && out.slice(-k) !== part.slice(0, k)) k--
    out += k > 0 ? part.slice(k) : `\n${part}`
  }
  return out
}

function pickContent(group) {
  const bestScore = Math.max(-1, ...group.map(item => scoreOf(item) ?? -1))
  const full = group.filter(isFullArtifact)
  if (full.length > 0) {
    const chosen = [...full].sort((a, b) => String(b.content ?? '').length - String(a.content ?? '').length)[0]
    return { ...chosen, ...(bestScore >= 0 ? { score: bestScore } : {}) }
  }
  const chunks = [...group].sort((a, b) => (chunkIndex(a) ?? 0) - (chunkIndex(b) ?? 0))
  return {
    ...(chunks[0] ?? {}),
    content: mergeChunkContents(chunks.map(item => String(item.content ?? ''))),
    ...(bestScore >= 0 ? { score: bestScore } : {}),
  }
}

function displayId(item, level) {
  const meta = item?.metadata ?? {}
  if (meta.file) return meta.file
  if (meta.name) {
    const category = meta.category ? `${meta.category}/` : ''
    const version = meta.version ? `@${meta.version}` : ''
    return `${category}${meta.name}${version}`
  }
  if (meta.base_id) return meta.base_id
  return `level-${level}-item`
}

export function safeItemFileName(id) {
  return String(id ?? 'item')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 90) || 'item'
}

export function groupLogicalItems(items = []) {
  const groups = new Map()
  for (const item of items) {
    const level = Number(item?.level ?? 0) || 0
    const key = logicalKey(item, level)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(item)
  }

  const logical = []
  for (const [key, group] of groups) {
    const chosen = pickContent(group)
    const level = Number(chosen?.level ?? group[0]?.level ?? 0) || 0
    const meta = { ...(group[0]?.metadata ?? {}), ...(chosen?.metadata ?? {}) }
    const id = displayId(chosen, level)
    logical.push({
      key,
      id,
      level,
      metadata: meta,
      content: String(chosen?.content ?? ''),
      chunks: group.filter(item => chunkIndex(item) !== null).length,
      ...(scoreOf(chosen) === null ? {} : { score: scoreOf(chosen) }),
    })
  }

  // El mismo artefacto puede llegar como chunk y como expansión del grafo.
  // Deduplicar por identidad visible (nivel + id) y conservar el contenido más
  // completo; nunca devolver dos ítems con el mismo nombre.
  const byIdentity = new Map()
  for (const item of logical.filter(entry => entry.content.trim().length > 0)) {
    const identity = `${item.level}:${item.id}`
    const current = byIdentity.get(identity)
    if (!current) {
      byIdentity.set(identity, item)
      continue
    }
    const richer = item.content.length > current.content.length ? item : current
    byIdentity.set(identity, {
      ...current,
      ...richer,
      metadata: { ...current.metadata, ...richer.metadata },
      chunks: Math.max(current.chunks, item.chunks),
      score: Math.max(current.score ?? -1, item.score ?? -1) >= 0
        ? Math.max(current.score ?? -1, item.score ?? -1)
        : undefined,
    })
  }

  return [...byIdentity.values()]
    .sort((a, b) => {
      if (a.level !== b.level) return a.level - b.level
      return String(a.id).localeCompare(String(b.id))
    })
}

export function isActiveCoreItem(item = {}) {
  if (Number(item.level) !== 3) return true
  const status = String(item?.metadata?.status ?? '').trim().toLowerCase()
  // El contrato actual exige status explícito en el core; un chunk sin status
  // es legacy pendiente de reparación y no debe colarse como activo.
  return status === 'active'
}

const LEVEL_TITLES = {
  2: 'Nivel 2 — Proyecto',
  3: 'Nivel 3 — Lecciones y componentes globales',
  4: 'Nivel 4 — Lineamientos corporativos',
}

// Formatea ítems lógicos COMPLETOS. No recorta ni omite en silencio.
export function formatContextItems(items = []) {
  if (!items.length) return ''
  const byLevel = new Map()
  for (const item of items) {
    const level = Number(item.level ?? 0) || 0
    if (!byLevel.has(level)) byLevel.set(level, [])
    byLevel.get(level).push(item)
  }
  const sections = []
  for (const [level, levelItems] of [...byLevel.entries()].sort((a, b) => a[0] - b[0])) {
    const title = LEVEL_TITLES[level] ?? `Nivel ${level || '—'}`
    const blocks = [...levelItems]
      .sort((a, b) => (scoreOf(b) ?? -1) - (scoreOf(a) ?? -1))
      .map(item => {
        const meta = item.metadata ?? {}
        const label = meta.name
          ? `[${meta.category ?? 'item'}${meta.applies_to ? ` · ${meta.applies_to}` : ''}] ${meta.name}${meta.version ? ` (${meta.version})` : ''}`
          : `[${meta.category ?? 'item'}] ${item.id}`
        const related = meta.related?.length ? ` — relacionado: ${meta.related.join(', ')}` : ''
        const relevance = scoreOf(item) === null ? '' : ` — relevancia: ${scoreOf(item).toFixed(2)}`
        return `#### ${label}${related}${relevance}\n\n${item.content.trim()}`
      })
    sections.push(`### ${title}\n\n${blocks.join('\n\n')}`)
  }
  return `## [GRAPHIFY CONTEXT]\n\n${sections.join('\n\n')}`
}
