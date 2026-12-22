import fsExtra from 'fs-extra'
import { join, relative, sep } from 'path'
import { DOC_CONTRACTS } from './docContracts.js'

const { pathExists, readFile, readdir } = fsExtra

const BASE_DOCS = new Set(Object.keys(DOC_CONTRACTS))
const MAX_PURPOSE = 160

function normalizeDocPath(value) {
  return String(value ?? '').replace(/\\/g, '/').replace(/^\.\//, '').trim()
}

export function isBaseDoc(doc) {
  return BASE_DOCS.has(normalizeDocPath(doc))
}

function stripFrontMatter(content) {
  return String(content ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
}

function firstHeading(content) {
  for (const line of stripFrontMatter(content).split(/\r?\n/)) {
    const text = line.trim()
    if (!text || text.startsWith('<!--')) continue
    const match = text.match(/^#\s+(.+?)\s*#*$/)
    if (match) return match[1].trim()
  }
  return null
}

function firstParagraph(content) {
  for (const line of stripFrontMatter(content).split(/\r?\n/)) {
    const text = line.trim()
    if (!text || text.startsWith('#') || text.startsWith('<!--') || text.startsWith('---')) continue
    return text
  }
  return null
}

export function purposeFromContent(content, doc = '') {
  const heading = firstHeading(content)
  const paragraph = firstParagraph(content)
  const fallback = normalizeDocPath(doc).split('/').pop()?.replace(/\.mdx?$/i, '') ?? ''
  return String(heading || paragraph || `Documento del proyecto: ${fallback || 'sin nombre'}`)
    .replace(/\s+/g, ' ')
    .slice(0, MAX_PURPOSE)
    .trim()
}

export function inferReaders(doc, contextDocsByRole = {}) {
  const target = normalizeDocPath(doc)
  const roles = []
  for (const [role, docs] of Object.entries(contextDocsByRole ?? {})) {
    if (!Array.isArray(docs)) continue
    if (docs.map(normalizeDocPath).includes(target)) roles.push(role)
  }
  return [...new Set(roles)].sort()
}

function defaultMaintainer(readers = []) {
  // Si el proyecto ya asigna el doc a un rol, ese rol lo mantiene. Si es
  // global/no asignado, el leader es el dueño por defecto.
  return readers.length === 1 ? readers[0] : 'leader'
}

export function buildDocContract(doc, content, {
  existing = {},
  contextDocsByRole = {},
  docMaintenance = {},
} = {}) {
  const rel = normalizeDocPath(doc)
  const previous = existing?.[rel] ?? {}
  const override = docMaintenance?.[rel] ?? {}
  const inferredReaders = inferReaders(rel, contextDocsByRole)
  const readers = Array.isArray(previous.readers) && previous.readers.length > 0
    ? previous.readers
    : inferredReaders
  const explicitOwner = String(override.maintainer ?? previous.maintainer ?? '').trim()
  const maintainer = explicitOwner || defaultMaintainer(readers)
  const finalReaders = maintainer && !readers.includes(maintainer)
    ? [...readers, maintainer].sort()
    : readers
  return {
    ...previous,
    purpose: previous.purpose ?? purposeFromContent(content, rel),
    readers: finalReaders,
    maintainer,
    owner_inferred: !explicitOwner,
    updateWhen: override.updateWhen ?? previous.updateWhen
      ?? `Update when the content or process described in ${rel} changes.`,
  }
}

async function walkDocs(dir, cwd, out) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      await walkDocs(full, cwd, out)
      continue
    }
    if (!/\.mdx?$/i.test(entry.name)) continue
    out.push(normalizeDocPath(relative(cwd, full).split(sep).join('/')))
  }
}

// Descubre documentos del proyecto bajo docs/**. No inventa contenido ni
// asigna lectores si el proyecto no los declaró.
export async function discoverProjectDocs(cwd = process.cwd()) {
  const root = join(cwd, 'docs')
  if (!await pathExists(root)) return []
  const out = []
  await walkDocs(root, cwd, out)
  return out.sort()
}

export async function planProjectDocContracts(cwd = process.cwd(), project = {}) {
  const docs = await discoverProjectDocs(cwd)
  const existing = project?.doc_contracts ?? {}
  const contextDocsByRole = project?.context_docs_by_role ?? {}
  const docMaintenance = project?.doc_maintenance ?? {}
  const custom = docs.filter(doc => !isBaseDoc(doc))
  const missing = {}
  for (const doc of custom) {
    if (existing[doc]) continue
    const content = await readFile(join(cwd, doc), 'utf8').catch(() => '')
    missing[doc] = buildDocContract(doc, content, {
      existing,
      contextDocsByRole,
      docMaintenance,
    })
  }
  return {
    docs,
    custom,
    missing,
    contracts: { ...existing, ...missing },
  }
}

// Agrega contratos faltantes sin pisar los declarados. Es idempotente.
export async function syncProjectDocContracts(cwd = process.cwd(), project = {}) {
  const plan = await planProjectDocContracts(cwd, project)
  const added = Object.keys(plan.missing)
  if (added.length === 0) return { project, added, docs: plan.docs }
  return {
    project: { ...project, doc_contracts: plan.contracts },
    added,
    docs: plan.docs,
  }
}

// Forma para setup: expone lo detectado y solo lo que falta.
export async function detectProjectDocs(cwd = process.cwd(), {
  existing = {},
  contextDocsByRole = {},
  docMaintenance = {},
} = {}) {
  const plan = await planProjectDocContracts(cwd, {
    doc_contracts: existing,
    context_docs_by_role: contextDocsByRole,
    doc_maintenance: docMaintenance,
  })
  return {
    files: plan.docs,
    custom: plan.custom,
    missing: plan.missing,
    source: 'docs/**/*.md',
  }
}
