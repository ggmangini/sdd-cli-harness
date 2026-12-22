import fsExtra from 'fs-extra'
import { join } from 'path'
import { HARNESS_CORE_PATH } from '../config/global.js'
import { listCoreArtifacts } from './core.js'

const { pathExists, readFile, writeFile, ensureDir } = fsExtra

const GRAPH_FILE = 'graph.json'
const GRAPH_VERSION = 1
// Solo estas claves del frontmatter son aristas. Cualquier otra
// (`scope`, `category`, `version`, ...) es metadata y no debe crear un nodo
// fantasma en el grafo.
const RELATION_KEYS = new Set([
  'related', 'related_to', 'depends_on', 'justified_by', 'justifies',
  'supersedes', 'superseded_by', 'implements', 'extends', 'uses', 'see_also',
])

export function graphPath(root = HARNESS_CORE_PATH) {
  return join(root, GRAPH_FILE)
}

export function coreNodeId(category, name) {
  return `${category}/${name}`
}

function emptyGraph() {
  return { version: GRAPH_VERSION, nodes: [], edges: [] }
}

export async function loadGraph({ root = HARNESS_CORE_PATH } = {}) {
  const file = graphPath(root)
  if (!await pathExists(file)) return emptyGraph()
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    return {
      version: GRAPH_VERSION,
      nodes: Array.isArray(parsed.nodes) ? parsed.nodes : [],
      edges: Array.isArray(parsed.edges) ? parsed.edges : [],
    }
  } catch {
    return emptyGraph()
  }
}

export async function saveGraph(graph, { root = HARNESS_CORE_PATH } = {}) {
  await ensureDir(root)
  const data = {
    version: GRAPH_VERSION,
    nodes: [...(graph.nodes ?? [])].sort((a, b) => a.id.localeCompare(b.id)),
    edges: [...(graph.edges ?? [])].sort((a, b) =>
      `${a.from}\0${a.to}\0${a.type}`.localeCompare(`${b.from}\0${b.to}\0${b.type}`)),
  }
  await writeFile(graphPath(root), JSON.stringify(data, null, 2) + '\n', 'utf8')
  return data
}

function parseList(value) {
  return String(value ?? '')
    .replace(/^\[|\]$/g, '')
    .split(',')
    .map(s => s.trim().replace(/^['"]|['"]$/g, ''))
    .filter(Boolean)
}

// Acepta "name", "category/name" o "type:name". `type` es una relación
// genérica (related, depends_on, justifies, ...), no un vocabulario de Twenty.
export function parseRelationRef(value, defaultType = 'related') {
  const raw = String(value ?? '').trim()
  if (!raw) return null
  const m = raw.match(/^([a-z][a-z0-9_-]*):(.+)$/i)
  if (m) return { type: m[1].replace(/_/g, '-').toLowerCase(), name: m[2].trim() }
  return { type: String(defaultType).replace(/_/g, '-').toLowerCase(), name: raw }
}

function frontmatterRelations(content) {
  const head = String(content ?? '').split(/^##\s+/m)[0]
  const out = []
  for (const line of head.split('\n')) {
    const m = line.match(/^([a-z][a-z0-9_-]*):\s*(.+)$/i)
    if (!m) continue
    const key = m[1].toLowerCase()
    if (!RELATION_KEYS.has(key)) continue
    for (const value of parseList(m[2])) {
      const ref = parseRelationRef(value, key)
      if (ref) out.push(ref)
    }
  }
  return out
}

function resolveTarget(nodes, ref) {
  const name = ref.name
  if (name.includes('/')) {
    const exact = nodes.find(n => n.id === name)
    if (exact) return exact
  }
  const matches = nodes.filter(n => n.name === name)
  return matches.length === 1 ? matches[0] : null
}

function addEdge(edges, from, ref, nodes) {
  const target = resolveTarget(nodes, ref)
  const to = target?.id ?? ref.name
  const key = `${from}\0${to}\0${ref.type}`
  if (edges.some(e => `${e.from}\0${e.to}\0${e.type}` === key)) return
  edges.push({
    from,
    to,
    type: ref.type,
    resolved: Boolean(target),
    ...(target ? { toCategory: target.category, toName: target.name } : {}),
  })
}

export async function rebuildGraph({ root = HARNESS_CORE_PATH } = {}) {
  const artifacts = await listCoreArtifacts({ root })
  const byIdentity = new Map()
  const versionNumber = (v) => parseInt(String(v ?? '').replace(/\D/g, ''), 10) || 0

  for (const artifact of artifacts) {
    const id = coreNodeId(artifact.category, artifact.name)
    const current = byIdentity.get(id)
    if (!current || artifact.status === 'active' ||
        versionNumber(artifact.version) > versionNumber(current.version)) {
      byIdentity.set(id, artifact)
    }
  }

  const nodes = [...byIdentity.values()].map(a => ({
    id: coreNodeId(a.category, a.name),
    type: a.category,
    category: a.category,
    name: a.name,
    version: a.version,
    status: a.status,
    applies_to: a.applies_to ?? null,
    related: a.related ?? [],
    path: a.path,
  }))

  const edges = []
  for (const artifact of byIdentity.values()) {
    const from = coreNodeId(artifact.category, artifact.name)
    const coreMd = await readFile(join(artifact.path, '.core.md'), 'utf8').catch(() => '')
    const refs = [
      ...(Array.isArray(artifact.related) ? artifact.related : []).map(v => parseRelationRef(v)),
      ...frontmatterRelations(coreMd),
    ].filter(Boolean)
    for (const ref of refs) addEdge(edges, from, ref, nodes)
  }

  return saveGraph({ nodes, edges }, { root })
}

export async function expandGraphItems(items = [], {
  root = HARNESS_CORE_PATH,
  depth = 1,
  maxNodes = 8,
} = {}) {
  const graph = await loadGraph({ root })
  if (!graph.nodes.length || !graph.edges.length) return items
  const byId = new Map(graph.nodes.map(n => [n.id, n]))
  const seedScores = new Map()
  for (const item of items) {
    const meta = item.metadata ?? {}
    if (!meta.name) continue
    const exact = graph.nodes.find(n => n.name === meta.name && (!meta.category || n.category === meta.category))
    if (!exact) continue
    const numeric = Number(item?.score)
    if (Number.isFinite(numeric)) seedScores.set(exact.id, numeric)
    else if (!seedScores.has(exact.id)) seedScores.set(exact.id, null)
  }

  const visited = new Set(seedScores.keys())
  const queue = [...seedScores.entries()].map(([id, score]) => ({
    id, depth: 0, seedId: id, seedScore: score,
  }))
  const selected = []
  while (queue.length > 0 && selected.length < maxNodes) {
    const { id, depth: d, seedId, seedScore } = queue.shift()
    if (d >= depth) continue
    for (const edge of graph.edges) {
      if (edge.from !== id || !edge.resolved) continue
      if (visited.has(edge.to)) continue
      const node = byId.get(edge.to)
      if (!node) continue
      visited.add(edge.to)
      selected.push({ node, seedId, seedScore })
      queue.push({ id: edge.to, depth: d + 1, seedId, seedScore })
    }
  }

  const extras = []
  for (const { node, seedId, seedScore } of selected) {
    const content = await readFile(join(node.path, '.core.md'), 'utf8').catch(() => '')
    if (!content.trim()) continue
    extras.push({
      level: 3,
      content,
      ...(Number.isFinite(seedScore) ? { score: seedScore } : {}),
      metadata: {
        name: node.name,
        category: node.category,
        version: node.version,
        applies_to: node.applies_to,
        related: node.related,
        related_by: 'graph',
        seed_id: seedId,
        seed_score: Number.isFinite(seedScore) ? seedScore : null,
      },
    })
  }
  return [...items, ...extras]
}

// Persiste una relación en el meta del artefacto origen y reconstruye el
// grafo. Sin esto, una arista añadida a graph.json se perdería al reindexar.
export async function addRelation(from, target, {
  root = HARNESS_CORE_PATH,
  type = 'related',
} = {}) {
  const entries = await listCoreArtifacts({ root })
  const source = entries.find(e => e.name === from && e.status === 'active')
    ?? entries.find(e => e.name === from)
  if (!source) throw new Error(`Artefacto origen no encontrado: ${from}`)
  const metaPath = join(source.path, 'meta.json')
  const meta = JSON.parse(await readFile(metaPath, 'utf8').catch(() => '{}'))
  const related = Array.isArray(meta.related) ? meta.related : []
  const ref = type === 'related' ? target : `${type}:${target}`
  if (!related.includes(ref)) related.push(ref)
  meta.related = related
  await writeFile(metaPath, JSON.stringify(meta, null, 2) + '\n', 'utf8')
  await rebuildGraph({ root })
  return { from: source.name, to: target, type }
}

export async function relationsFor(name, { root = HARNESS_CORE_PATH } = {}) {
  const graph = await loadGraph({ root })
  const node = graph.nodes.find(n => n.name === name)
  if (!node) return { node: null, outgoing: [], incoming: [] }
  return {
    node,
    outgoing: graph.edges.filter(e => e.from === node.id),
    incoming: graph.edges.filter(e => e.to === node.id),
  }
}
