import simpleGit from 'simple-git'
import { resolveBaseBranch } from '../git/branches.js'
import {
  loadProjectBoundary,
  gitIgnoredPaths,
  isImpactCandidate,
} from '../project/scope.js'

// Archivos de estado/documentación que no deben disparar toda la matriz.
// Cambiar `impl.json` o `qa_matrix.json` no re-ejecuta 54 checks.
const IMPACT_IGNORE_RE = /^(?:progress\/|feature_list\.json$|CHECKPOINTS\.md$|\.harness\/|\.git\/|node_modules\/|test-results\/|playwright-report\/|coverage\/|dist\/|target\/|\.next\/|\.cache\/)/i

export function normalizeImpactPath(file) {
  return String(file ?? '').replace(/\\/g, '/').replace(/^\.\//, '').trim()
}

export function isImpactIgnored(file) {
  return IMPACT_IGNORE_RE.test(normalizeImpactPath(file))
}

export function artifactTokens(test = {}) {
  const raw = String(test?.artifact ?? '').trim()
  if (!raw) return []
  return [...new Set(raw.split(/[|,;\n]+/).map(token => token.trim()).filter(Boolean))]
}

export function looksLikePath(token) {
  const text = normalizeImpactPath(token)
  return /\.(?:[a-z0-9]{1,8})$/i.test(text) ||
    /^(?:src|app|lib|packages|services|docs|migrations?|scripts|test|tests)\//i.test(text)
}

// Un test sin artifact es global. Un artifact que no parece ruta (flujo,
// endpoint, "global") también se considera global para no omitirlo por error.
export function testTouchesFiles(test, changedFiles = [], { fileExists = null } = {}) {
  // `global: true` = transversal/incondicional: nunca se omite por impacto,
  // aunque también declare un artifact descriptivo (ej. package.json).
  if (test?.global === true) return true
  const tokens = artifactTokens(test)
  if (tokens.length === 0) return true
  const files = changedFiles.map(normalizeImpactPath).filter(Boolean)
  const pathTokens = tokens.filter(looksLikePath)
  if (pathTokens.length === 0) return true
  return pathTokens.some(token => {
    // Un artifact de directorio suele venir con barra final ("src/"). Sin
    // normalizarla, "src/" no matchea "src/foo.ts" y el test se omite (A-28).
    const art = normalizeImpactPath(token).replace(/\/+$/, '')
    if (!art) return true
    if (files.some(file => file === art || file.startsWith(`${art}/`) || art.startsWith(`${file}/`))) return true
    const base = art.split('/').pop()
    if (Boolean(base) && files.some(file => file.split('/').pop() === base)) return true
    // Fail-open: si el artifact parece ruta pero no existe en el repo, no
    // podemos mapearlo con confianza. Se ejecuta para no omitir cobertura.
    if (typeof fileExists === 'function' && !fileExists(art)) return true
    return false
  })
}

export function selectMatrixTests(qaMatrix = {}, {
  changedFiles = null,
  full = false,
  onlyNames = null,
  fileExists = null,
  includeTicketArtifacts = false,
  ticketId = null,
} = {}) {
  const all = [...(qaMatrix?.automated_tests ?? []), ...(qaMatrix?.manual_tests ?? [])]
  let selected = all

  if (Array.isArray(onlyNames) && onlyNames.length > 0) {
    const names = new Set(onlyNames)
    selected = selected.filter(test => names.has(test?.name))
  } else if (!full && changedFiles !== null) {
    const impactful = changedFiles.map(normalizeImpactPath).filter(file => file && !isImpactIgnored(file))
    // A-33 opt-in: un artifact bajo progress/<ticket>/ es local al ticket. No
    // se mezcla con source, pero si su path exacto cambió, el test se ejecuta.
    const ticketPrefix = ticketId ? `progress/${normalizeImpactPath(ticketId)}/` : null
    const ticketFiles = includeTicketArtifacts && ticketPrefix
      ? changedFiles.map(normalizeImpactPath).filter(file => file.startsWith(ticketPrefix))
      : []
    const hasImpact = impactful.length > 0 || ticketFiles.length > 0
    selected = !hasImpact
      ? selected.filter(test => {
        if (test?.global === true) return true
        const tokens = artifactTokens(test)
        // Sin cambios de código: solo globales. Los artifacts de flujo/endpoint
        // no son rutas y también se consideran globales.
        return tokens.length === 0 || tokens.every(token => !looksLikePath(token))
      })
      : selected.filter(test =>
        testTouchesFiles(test, impactful, { fileExists }) ||
        (ticketFiles.length > 0 && testTouchesFiles(test, ticketFiles, { fileExists }))
      )
  }

  const selectedNames = new Set(selected.map(test => test?.name))
  return {
    selected,
    skipped: all.filter(test => !selectedNames.has(test?.name)),
    changedFiles: changedFiles ?? null,
  }
}

export async function changedFilesForImpact(cwd = process.cwd(), baseBranch = null, {
  boundary = null,
  ignored = null,
  filesModified = [],
  applyBoundary = true,
  declaredOnly = false,
} = {}) {
  const normalize = (list) => [...new Set((list ?? []).map(normalizeImpactPath).filter(Boolean))]
  if (declaredOnly) {
    const declared = normalize(filesModified)
    if (!applyBoundary) return declared
    const resolvedBoundary = boundary ?? await loadProjectBoundary(cwd).catch(() => null)
    if (!resolvedBoundary) return declared
    const resolvedIgnored = ignored ?? await gitIgnoredPaths(cwd, declared).catch(() => new Set())
    return declared.filter(path => isImpactCandidate(path, resolvedBoundary, { ignored: resolvedIgnored }))
  }

  const git = simpleGit(cwd)
  if (!await git.checkIsRepo().catch(() => false)) return null
  let base = baseBranch
  if (!base) {
    try { base = resolveBaseBranch(await git.branchLocal()) } catch { base = 'main' }
  }
  const committed = await git.raw(['diff', '--name-only', `${base}...HEAD`]).catch(() => '')
  const status = await git.status().catch(() => null)
  const dirty = (status?.files ?? []).map(file => file.path)
  const all = normalize([
    ...committed.split('\n'),
    ...dirty,
    ...(filesModified ?? []),
  ])

  if (!applyBoundary) return all
  const resolvedBoundary = boundary ?? await loadProjectBoundary(cwd).catch(() => null)
  if (!resolvedBoundary) return all
  const resolvedIgnored = ignored ?? await gitIgnoredPaths(cwd, all).catch(() => new Set())
  return all.filter(path => isImpactCandidate(path, resolvedBoundary, { ignored: resolvedIgnored }))
}
