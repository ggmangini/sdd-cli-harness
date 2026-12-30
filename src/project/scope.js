import fsExtra from 'fs-extra'
import { join } from 'path'
import { spawn } from 'child_process'
import { isToolingPath, readToolingManifest, TOOLING_GENERATED_PATHS } from './tooling.js'

const { pathExists, readFile } = fsExtra

// ─── Frontera source / no-source ────────────────────────────────────────────
// Una sola definición para todo el CLI. El proyecto la declara una vez
// (`harness setup` / harness.config.json) y el runtime solo la aplica:
//
//   commitScope  = source + progress/<ticket> + source_exceptions
//   impactScope  = source + source_exceptions
//   stash        = todo lo que NO sea non-source
//
// Si un path no está en el scope, no se commitea, no se stashea y no dispara
// checks, aunque `git status` lo muestre sucio.

export const DEFAULT_SOURCE_PATHS = [
  'src/',
  'app/',
  'lib/',
  'packages/',
  'services/',
  'db/',
  'migrations/',
  'docs/',
  'scripts/',
  'tests/',
  'test/',
  'specs/',
]

export const DEFAULT_SOURCE_EXCEPTIONS = [
  'harness.config.json',
  'opencode.json',
  'package.json',
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'npm-shrinkwrap.json',
  'pyproject.toml',
  'poetry.lock',
  'Pipfile',
  'Pipfile.lock',
  'requirements.txt',
  'Cargo.toml',
  'Cargo.lock',
  'go.mod',
  'go.sum',
  'composer.json',
  'composer.lock',
  'Gemfile',
  'Gemfile.lock',
  'Dockerfile',
  'docker-compose.yml',
  'docker-compose.yaml',
  // Plantillas de entorno: configuración compartida, no secretos.
  '.env.example',
  '.env.sample',
  '.env.template',
]

export const DEFAULT_NON_SOURCE_PATHS = [
  'node_modules/',
  '.venv/',
  'venv/',
  'env/',
  'target/',
  'dist/',
  'build/',
  'out/',
  'coverage/',
  'test-results/',
  'playwright-report/',
  '.next/',
  '.nuxt/',
  '.cache/',
  '.turbo/',
  '.harness/',
  '.claude/',
  '.opencode/',
  'AGENTS.md',
  'CLAUDE.md',
  // opencode.json es source_exception: contiene la política de seguridad y se
  // commitea. No puede estar a la vez en non_source (A-07).
  'feature_list.json',
  'harness.config.local.json',
  'mcp.config.json',
  'progress/current.md',
  '.env',
  '.env.local',
]

const DRAFT_TICKET_FILE_RE = /^progress\/[^/]+\/fails\/[^/]+\.draft\.json$/

export function normalizeProjectPath(path) {
  return String(path ?? '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .trim()
}

function normalizePrefix(path) {
  return normalizeProjectPath(path).replace(/\/+$/, '')
}

export function pathMatches(path, pattern) {
  const norm = normalizeProjectPath(path)
  const base = normalizePrefix(pattern)
  if (!norm || !base) return false
  // `.` = raíz del proyecto: cubre archivos sueltos (README, configs) sin
  // listar cada uno. La frontera non-source sigue teniendo prioridad.
  if (base === '.') return true
  return norm === base || norm.startsWith(`${base}/`)
}

export function isDraftTicketFile(path) {
  return DRAFT_TICKET_FILE_RE.test(normalizeProjectPath(path))
}

function matchesAny(path, patterns) {
  return (patterns ?? []).some(pattern => pathMatches(path, pattern))
}

// ─── Boundary ───────────────────────────────────────────────────────────────

async function readRawConfig(cwd) {
  const file = join(cwd, 'harness.config.json')
  if (!await pathExists(file)) return {}
  try {
    return JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
  } catch {
    return {}
  }
}

function uniqueNormalized(values) {
  return [...new Set((values ?? []).map(normalizeProjectPath).filter(Boolean))]
}

export async function loadProjectBoundary(cwd = process.cwd()) {
  const raw = await readRawConfig(cwd)
  const project = raw?.project ?? {}
  const configuredSource = Array.isArray(project.source_paths) && project.source_paths.length > 0
  const manifest = await readToolingManifest(cwd).catch(() => null)

  return {
    // null = no hay frontera explícita: todo lo que no sea non-source es source.
    sourcePaths: configuredSource ? uniqueNormalized(project.source_paths) : null,
    sourceExceptions: uniqueNormalized([
      ...DEFAULT_SOURCE_EXCEPTIONS,
      ...(Array.isArray(project.source_exceptions) ? project.source_exceptions : []),
    ]),
    nonSourcePaths: uniqueNormalized([
      ...DEFAULT_NON_SOURCE_PATHS,
      ...(Array.isArray(project.non_source_paths) ? project.non_source_paths : []),
    ]),
    toolingPaths: uniqueNormalized([
      ...TOOLING_GENERATED_PATHS,
      ...(manifest?.paths ?? []),
    ]),
    // Docs con contrato declarado (base + project.doc_contracts). Permite que
    // una task de documentación sea válida aunque docs/ no esté en source_paths.
    docPaths: uniqueNormalized([
      'docs/architecture.md',
      'docs/conventions.md',
      'docs/specs.md',
      'docs/verification.md',
      'docs/lecciones.md',
      'docs/lessons.md',
      ...Object.keys(project.doc_contracts ?? {}),
    ]),
    explicitSource: configuredSource,
  }
}

// Validación temprana de un path declarado como trabajo (task/spec/matriz):
// rechaza paths de OTRO ticket y paths fuera de la frontera declarada. No
// bloquea docs con contrato declarado; eso lo valida el gate documental.
export function workPathBoundaryIssue(path, { ticketId = null, boundary = null, allowedDocPaths = null } = {}) {
  const norm = normalizeProjectPath(path)
  if (!norm) return 'path vacío'
  if (isDraftTicketFile(norm)) return 'draft temporal de fail (no es trabajo)'
  if (norm.startsWith('progress/')) {
    if (ticketId && isTicketArtifact(norm, ticketId)) return null
    return 'pertenece a otro ticket o a estado local (progress/<otro-ticket>/...)'
  }
  const docPaths = allowedDocPaths ?? boundary?.docPaths ?? []
  if (docPaths.some(pattern => pathMatches(norm, pattern))) return null
  const classification = classifyPath(norm, { ticketId, boundary })
  if (isCommitableCategory(classification.category)) return null
  return classification.reason || 'fuera de project.source_paths/source_exceptions'
}

export function isSourceException(path, boundary) {
  return matchesAny(normalizeProjectPath(path), boundary?.sourceExceptions)
}

export function isNonSource(path, boundary, { ignored = null } = {}) {
  const norm = normalizeProjectPath(path)
  if (!norm) return true
  if (isDraftTicketFile(norm)) return true
  // Una excepción explícita (lockfile, config compartida) siempre se commitea.
  if (isSourceException(norm, boundary)) return false
  if (matchesAny(norm, boundary?.nonSourcePaths)) return true
  if (isToolingPath(norm, boundary?.toolingPaths)) return true
  if (ignored instanceof Set && ignored.has(norm)) return true
  return false
}

export function isSourcePath(path, boundary, options = {}) {
  const norm = normalizeProjectPath(path)
  if (!norm) return false
  if (isNonSource(norm, boundary, options)) return false
  if (isSourceException(norm, boundary)) return true
  // Sin source_paths explícitos: todo lo no non-source es source. Esto permite
  // migrar proyectos existentes sin romper su primer commit.
  if (!boundary?.sourcePaths) return true
  return matchesAny(norm, boundary.sourcePaths)
}

export function isTicketArtifact(path, ticketId) {
  const norm = normalizeProjectPath(path)
  if (!ticketId || !norm) return false
  if (isDraftTicketFile(norm)) return false
  return norm === `progress/${ticketId}` || norm.startsWith(`progress/${ticketId}/`)
}

export function isInTicketScope(path, { ticketId, filesModified = [], boundary } = {}) {
  const norm = normalizeProjectPath(path)
  if (!norm) return false
  if (isTicketArtifact(norm, ticketId)) return true
  if ((filesModified ?? []).some(f => normalizeProjectPath(f) === norm)) return true
  return isSourcePath(norm, boundary)
}

// Impact map = source (no progress/, no estado). Un cambio en `state.json`,
// `qa_approval.json` o `impl.json` no dispara 50 checks.
export function isImpactCandidate(path, boundary, options = {}) {
  const norm = normalizeProjectPath(path)
  if (!norm) return false
  if (norm.startsWith('progress/')) return false
  return isSourcePath(norm, boundary, options)
}

// ─── Clasificación y filtros ────────────────────────────────────────────────

export function classifyPath(path, { ticketId = null, boundary, ignored = null } = {}) {
  const norm = normalizeProjectPath(path)
  if (!norm) return { path: norm, category: 'non_source', reason: 'path vacío' }
  if (isDraftTicketFile(norm)) {
    return { path: norm, category: 'non_source', reason: 'draft temporal de fail' }
  }
  if (isTicketArtifact(norm, ticketId)) {
    return { path: norm, category: 'ticket', reason: 'artefacto del ticket' }
  }
  if (isSourceException(norm, boundary)) {
    return { path: norm, category: 'source_exception', reason: 'excepción de commit' }
  }
  if (isToolingPath(norm, boundary?.toolingPaths)) {
    return { path: norm, category: 'tooling', reason: 'tooling generado por el CLI' }
  }
  if (matchesAny(norm, boundary?.nonSourcePaths)) {
    return { path: norm, category: 'non_source', reason: 'declarado non-source' }
  }
  // `progress/` solo se commitea por ticket (o el historial global). Un
  // archivo de OTRO ticket no es source aunque `progress/` esté en la config.
  if (norm.startsWith('progress/')) {
    if (norm === 'progress/history.md') {
      return { path: norm, category: 'source', reason: 'historial global' }
    }
    return { path: norm, category: 'unscoped', reason: 'pertenece a otro ticket o a estado local' }
  }
  if (ignored instanceof Set && ignored.has(norm)) {
    return { path: norm, category: 'ignored', reason: 'ignorado por git' }
  }
  if (boundary?.sourcePaths && matchesAny(norm, boundary.sourcePaths)) {
    return { path: norm, category: 'source', reason: 'source del proyecto' }
  }
  if (!boundary?.sourcePaths) {
    return { path: norm, category: 'source', reason: 'source (frontera permisiva)' }
  }
  return { path: norm, category: 'unscoped', reason: 'fuera de source_paths' }
}

export function isCommitableCategory(category) {
  return category === 'source' || category === 'source_exception' || category === 'ticket'
}

export function filterDeclaredPaths(paths, { ticketId = null, boundary, ignored = null } = {}) {
  const accepted = []
  const rejected = []
  for (const raw of paths ?? []) {
    const result = classifyPath(raw, { ticketId, boundary, ignored })
    if (isCommitableCategory(result.category)) accepted.push(result.path)
    else rejected.push(result)
  }
  return { accepted, rejected }
}

export function filterCommitScope(paths, options = {}) {
  return filterDeclaredPaths(paths, options)
}

// ─── git check-ignore en batch ──────────────────────────────────────────────

export function gitIgnoredPaths(cwd, paths = []) {
  const list = uniqueNormalized(paths)
  if (list.length === 0) return Promise.resolve(new Set())
  return new Promise(resolve => {
    let out = ''
    let settled = false
    const done = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    let child
    try {
      child = spawn('git', ['check-ignore', '--stdin', '--no-index'], {
        cwd,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
      })
    } catch {
      return done(new Set())
    }
    child.stdout.on('data', chunk => { out += chunk })
    child.on('error', () => done(new Set()))
    child.on('close', () => {
      done(new Set(out.split(/\r?\n/).map(normalizeProjectPath).filter(Boolean)))
    })
    try {
      child.stdin.write(list.join('\n') + '\n')
      child.stdin.end()
    } catch {
      done(new Set())
    }
  })
}

// ─── Helpers de alto nivel para flujos ──────────────────────────────────────

export async function boundaryWithIgnored(cwd, paths = []) {
  const boundary = await loadProjectBoundary(cwd)
  const ignored = await gitIgnoredPaths(cwd, paths)
  return { boundary, ignored }
}

export async function classifyProjectPaths(paths, { cwd = process.cwd(), ticketId = null } = {}) {
  const boundary = await loadProjectBoundary(cwd)
  const ignored = await gitIgnoredPaths(cwd, paths)
  return (paths ?? []).map(path => classifyPath(path, { ticketId, boundary, ignored }))
}

export async function isPathNonSource(path, { cwd = process.cwd(), ignored = null } = {}) {
  const boundary = await loadProjectBoundary(cwd)
  return isNonSource(path, boundary, { ignored })
}
