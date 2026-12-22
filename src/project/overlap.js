import fsExtra from 'fs-extra'
import { join } from 'path'
import { normalizeProjectPath } from './scope.js'

const { pathExists, readFile } = fsExtra

// Detección de solapamiento entre tickets paused/in_progress. Es advisory:
// nunca bloquea. Sirve para que "no tocan los mismos archivos" no oculte que
// comparten componente, migraciones, lockfile o docs de arquitectura.

export const SHARED_TICKET_FILES = [
  'package.json',
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'npm-shrinkwrap.json',
  'harness.config.json',
  'harness.config.local.json',
  'docs/architecture.md',
]

const SHARED_SET = new Set(SHARED_TICKET_FILES)
const SOURCE_PREFIXES = ['src/', 'app/', 'lib/', 'packages/', 'services/', 'scripts/', 'tests/', 'test/']
const PATH_RE = /(?:^|[\s`'"(])((?:src|app|lib|packages|services|db|migrations|docs|scripts|tests|test|specs)\/[A-Za-z0-9._@%+\-/]+)/g

function unique(values) {
  return [...new Set((values ?? []).map(normalizeProjectPath).filter(Boolean))]
}

function extractPaths(text) {
  const out = []
  const raw = String(text ?? '')
  let match
  while ((match = PATH_RE.exec(raw)) !== null) out.push(match[1])
  return out
}

function componentOf(path) {
  const norm = normalizeProjectPath(path)
  if (!norm) return null
  if (SHARED_SET.has(norm)) return null
  if (norm === 'db' || norm.startsWith('db/') || norm === 'migrations' || norm.startsWith('migrations/') || norm.endsWith('.sql')) {
    return 'db/migrations'
  }
  if (!SOURCE_PREFIXES.some(prefix => norm.startsWith(prefix))) return null
  const parts = norm.split('/')
  if (parts.length < 2) return null
  // Componente estable: src/fields, src/modules, app/api, etc.
  return parts.slice(0, 2).join('/')
}

function addFootprint(footprint, path, source) {
  const norm = normalizeProjectPath(path)
  if (!norm || norm.startsWith('progress/')) return
  footprint.paths.add(norm)
  if (SHARED_SET.has(norm)) {
    footprint.shared.add(norm)
    return
  }
  const component = componentOf(norm)
  if (component) footprint.components.add(component)
  if (source) footprint.sources.set(norm, source)
}

async function readJson(file) {
  try {
    return JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
  } catch {
    return null
  }
}

export async function collectTicketFootprint(feature, cwd = process.cwd()) {
  const ticketId = feature?.jira_id ?? feature?.id
  const footprint = {
    ticketId,
    paths: new Set(),
    components: new Set(),
    shared: new Set(),
    contracts: new Set(),
    sources: new Map(),
  }
  if (!ticketId) return footprint
  const dir = join(cwd, 'progress', ticketId)

  const impl = await readJson(join(dir, 'impl.json'))
  for (const path of impl?.files_modified ?? []) addFootprint(footprint, path, 'impl.json')

  const matrix = await readJson(join(dir, 'qa_matrix.json'))
  for (const test of [...(matrix?.automated_tests ?? []), ...(matrix?.manual_tests ?? [])]) {
    if (test?.artifact) addFootprint(footprint, test.artifact, 'qa_matrix.json')
  }

  const discovery = await readJson(join(dir, 'discovery.json'))
  if (discovery) {
    for (const item of [...(discovery.fields ?? []), ...(discovery.functions ?? []), ...(discovery.tasks ?? [])]) {
      const text = typeof item === 'string' ? item : JSON.stringify(item)
      for (const path of extractPaths(text)) addFootprint(footprint, path, 'discovery.json')
    }
    for (const contract of discovery.contracts ?? []) {
      const value = typeof contract === 'string'
        ? contract
        : contract?.name ?? contract?.contract ?? contract?.id
      if (value) footprint.contracts.add(String(value).trim())
    }
  }

  for (const spec of ['design.md', 'tasks.md']) {
    const file = join(dir, 'specs', spec)
    if (!await pathExists(file)) continue
    const text = await readFile(file, 'utf8').catch(() => '')
    for (const path of extractPaths(text)) addFootprint(footprint, path, `specs/${spec}`)
  }

  return footprint
}

function intersection(a, b) {
  const out = []
  for (const value of a) if (b.has(value)) out.push(value)
  return out
}

export async function findTicketOverlap(features, cwd = process.cwd()) {
  const candidates = (features ?? []).filter(f => ['paused', 'in_progress'].includes(f.status))
  const footprints = new Map()
  for (const feature of candidates) {
    footprints.set(feature.jira_id, await collectTicketFootprint(feature, cwd))
  }

  const overlaps = []
  for (let i = 0; i < candidates.length; i++) {
    for (let j = i + 1; j < candidates.length; j++) {
      const a = footprints.get(candidates[i].jira_id)
      const b = footprints.get(candidates[j].jira_id)
      const exact = intersection(a.paths, b.paths)
      const components = intersection(a.components, b.components)
      const shared = intersection(a.shared, b.shared)
      const contracts = intersection(a.contracts, b.contracts)
      if (exact.length === 0 && components.length === 0 && shared.length === 0 && contracts.length === 0) {
        continue
      }
      overlaps.push({
        a: candidates[i].jira_id,
        b: candidates[j].jira_id,
        exact,
        components,
        shared,
        contracts,
      })
    }
  }
  return overlaps
}

export function overlapsForTicket(overlaps, ticketId) {
  return (overlaps ?? []).filter(item => item.a === ticketId || item.b === ticketId)
}

export function formatOverlapLine(overlap) {
  const parts = []
  if (overlap.exact?.length) parts.push(`archivos: ${overlap.exact.join(', ')}`)
  if (overlap.components?.length) parts.push(`componentes: ${overlap.components.join(', ')}`)
  if (overlap.shared?.length) parts.push(`compartidos: ${overlap.shared.join(', ')}`)
  if (overlap.contracts?.length) parts.push(`contratos: ${overlap.contracts.join(', ')}`)
  return `${overlap.a} ↔ ${overlap.b}: ${parts.join(' · ')}`
}
