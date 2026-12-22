import {
  DEFAULT_SOURCE_EXCEPTIONS,
  DEFAULT_NON_SOURCE_PATHS,
  normalizeProjectPath,
  pathMatches,
  classifyPath,
} from '../project/scope.js'
import { TOOLING_GENERATED_PATHS } from '../project/tooling.js'
import { isHiddenRoot } from './observations.js'

// ─── Decisión vs observación ────────────────────────────────────────────────
// `decisions` es la sección humana del plan. Un valor solo se aplica si está
// aceptado explícitamente; el CLI nunca la escribe por su cuenta.

export function decisionValue(decisions, field) {
  const entry = decisions?.[field]
  if (!entry || entry.accepted === false) return undefined
  return entry.value
}

function hasDecision(decisions, field) {
  return decisionValue(decisions, field) !== undefined
}

function unique(values) {
  return [...new Set((values ?? []).map(normalizeProjectPath).filter(Boolean))]
}

// ─── Detección de roots ─────────────────────────────────────────────────────

function detectedSourceRoots(facts, nonSourcePaths, sourceExceptions = []) {
  const roots = []
  const isException = (path) => sourceExceptions.some(pattern => pathMatches(path, pattern))
  for (const entry of facts.roots ?? []) {
    const root = entry.root === '.' ? '.' : entry.root
    if (root === '.') continue
    if (root === 'progress/') continue
    if (isHiddenRoot(root)) continue
    if (nonSourcePaths.some(pattern => pathMatches(root, pattern))) continue
    if (TOOLING_GENERATED_PATHS.some(pattern => pathMatches(root, pattern))) continue
    roots.push(root)
  }
  // Archivos sueltos de la raíz (README, configs de proyecto): se declaran
  // individualmente. No se usa `.` como wildcard: eso haría que cualquier
  // archivo nuevo fuera source y eliminaría la frontera.
  for (const file of facts.tracked ?? []) {
    const norm = normalizeProjectPath(file)
    if (norm.includes('/')) continue
    if (isException(norm)) continue
    if (nonSourcePaths.some(pattern => pathMatches(norm, pattern))) continue
    if (TOOLING_GENERATED_PATHS.some(pattern => pathMatches(norm, pattern))) continue
    roots.push(norm)
  }
  return unique(roots)
}

function classificationToBoundary(classification = {}) {
  const files = classification.files && typeof classification.files === 'object'
    ? Object.entries(classification.files)
    : []
  const sourceFromFiles = files.filter(([, category]) => category === 'source').map(([path]) => path)
  const nonSourceFromFiles = files
    .filter(([, category]) => ['generated', 'vendored', 'non_source', 'tooling'].includes(category))
    .map(([path]) => path)
  return {
    sourcePaths: unique([
      ...(classification.source_paths ?? []),
      ...sourceFromFiles,
    ]),
    sourceExceptions: unique(classification.source_exceptions ?? []),
    nonSourcePaths: unique([
      ...(classification.non_source_paths ?? []),
      ...nonSourceFromFiles,
    ]),
    notes: classification.notes ?? null,
  }
}

// ─── Propuesta de base_branch ───────────────────────────────────────────────
// Declaración vs observación. Un valor declarado no se pisa: si el remoto
// difiere, se emite un conflicto que requiere decisión humana.

export function proposeBaseBranch(facts, project = {}, decisions = {}) {
  const declared = String(project.base_branch ?? '').trim()
  const legacy = String(project.default_branch ?? '').trim()
  const remote = facts.remoteDefaultBranch ?? null
  const decided = decisionValue(decisions, 'project.base_branch')
  if (decided !== undefined) {
    return { value: decided, source: 'decision', resolved: true }
  }
  if (declared) {
    if (remote && declared !== remote) {
      return {
        value: declared,
        source: 'config',
        conflict: { declared, observed: remote },
        reason: `project.base_branch="${declared}" no coincide con origin/HEAD="${remote}"`,
      }
    }
    return { value: declared, source: 'config' }
  }
  if (legacy) {
    if (remote && legacy !== remote) {
      return {
        value: legacy,
        source: 'default_branch',
        legacy: true,
        conflict: { declared: legacy, observed: remote },
        reason: `project.default_branch="${legacy}" no coincide con origin/HEAD="${remote}"`,
      }
    }
    return { value: legacy, source: 'default_branch', legacy: true, adopt: true }
  }
  if (remote) return { value: remote, source: 'origin/HEAD', adopt: true }
  const local = facts.localBranches ?? []
  const pick = local.includes('main') ? 'main' : local.includes('master') ? 'master' : null
  if (pick) return { value: pick, source: 'local branches', adopt: true, confidence: 'medium' }
  return { value: undefined, source: 'none', pending: true }
}

export function proposeBranchSource(facts, project = {}, decisions = {}) {
  const decided = decisionValue(decisions, 'project.branch_source')
  if (decided !== undefined) return { value: decided, source: 'decision', resolved: true }
  if (Object.prototype.hasOwnProperty.call(project, 'branch_source')) {
    return { value: project.branch_source, source: 'config' }
  }
  if (facts.hasOrigin || facts.remoteDefaultBranch) {
    // Hay remoto y nadie declaró estrategia: es una decisión, no un default
    // silencioso. Se propone origin porque evita arrastrar commits locales.
    return {
      value: 'origin',
      source: 'proposal',
      pending: true,
      options: ['origin', 'local'],
      proposed: 'origin',
    }
  }
  return { value: 'local', source: 'no remote', adopt: true }
}

export function proposeMergePolicy(project = {}, decisions = {}) {
  const decided = decisionValue(decisions, 'project.merge_policy')
  if (decided !== undefined) return { value: decided, source: 'decision', resolved: true }
  if (project.merge_policy) return { value: project.merge_policy, source: 'config' }
  // Sin política = comportamiento actual (PR si hay GitHub; local si no) con
  // aviso explícito. No es una decisión pendiente.
  return { value: null, source: 'default', auto: true, options: ['pr', 'local'] }
}

// ─── Propuesta completa ─────────────────────────────────────────────────────

export function buildProposal(facts, {
  config = {},
  classification = {},
  decisions = {},
} = {}) {
  const project = config?.project ?? {}
  const classified = classificationToBoundary(classification)
  const present = new Set([
    ...(facts.tracked ?? []),
    ...(facts.presentFiles ?? []),
    ...(facts.lockfiles ?? []),
    ...(facts.manifests ?? []),
  ].map(normalizeProjectPath))
  const existsInProject = (path) => {
    const norm = normalizeProjectPath(path)
    if (!norm) return false
    if (present.has(norm)) return true
    // Una excepción puede ser un directorio: basta con que exista un archivo
    // debajo. No se inventan rutas ausentes (A-08).
    return [...present].some(file => file.startsWith(`${norm}/`))
  }

  // Excepciones: defaults + config + clasificación, solo si existen hoy.
  const decidedExceptions = decisionValue(decisions, 'project.source_exceptions')
  const sourceExceptions = unique(
    Array.isArray(decidedExceptions)
      ? decidedExceptions.filter(existsInProject)
      : [
        ...DEFAULT_SOURCE_EXCEPTIONS.filter(existsInProject),
        ...(Array.isArray(project.source_exceptions) ? project.source_exceptions.filter(existsInProject) : []),
        ...classified.sourceExceptions.filter(existsInProject),
        ...(facts.lockfiles ?? []),
      ]
  )

  // Non-source: defaults + config + clasificación. La excepción gana (A-07).
  const decidedNonSource = decisionValue(decisions, 'project.non_source_paths')
  const nonSourcePaths = unique(
    Array.isArray(decidedNonSource)
      ? decidedNonSource
      : [
        ...DEFAULT_NON_SOURCE_PATHS,
        ...(Array.isArray(project.non_source_paths) ? project.non_source_paths : []),
        ...classified.nonSourcePaths,
      ]
  ).filter(path => !sourceExceptions.some(exception => pathMatches(path, exception)))

  const explicitSource = Array.isArray(project.source_paths) && project.source_paths.length > 0
  const detected = detectedSourceRoots(facts, nonSourcePaths, sourceExceptions)
  const decidedSource = decisionValue(decisions, 'project.source_paths')
  const baseSource = explicitSource
    ? unique([...project.source_paths, ...classified.sourcePaths])
    : unique([...detected, ...classified.sourcePaths])
  const sourcePaths = unique(
    Array.isArray(decidedSource)
      ? [...decidedSource, ...classified.sourcePaths]
      : baseSource
  )
  // Roots de directorio nuevos que el config explícito no declara. No se
  // agregan sin decisión: `source_paths` existente es una decisión previa.
  const newRoots = explicitSource
    ? detected
      .filter(root => root.endsWith('/'))
      .filter(root => !sourcePaths.some(path => pathMatches(root, path) || pathMatches(path, root)))
    : []

  const base = proposeBaseBranch(facts, project, decisions)
  const branchSource = proposeBranchSource(facts, project, decisions)
  const mergePolicy = proposeMergePolicy(project, decisions)

  const boundary = {
    sourcePaths,
    sourceExceptions,
    nonSourcePaths,
    toolingPaths: TOOLING_GENERATED_PATHS,
  }
  const tracked = facts.tracked ?? []
  const gitRmCached = []
  const keepTracked = []
  for (const file of tracked) {
    const cls = classifyPath(file, { boundary })
    if (cls.category === 'source' || cls.category === 'source_exception' || cls.category === 'ticket') continue
    if (cls.category === 'non_source' || cls.category === 'tooling' || cls.category === 'ignored') {
      gitRmCached.push(file)
    } else {
      keepTracked.push(file)
    }
  }

  // Todo non-source se ignora; los paths de estado local también. `progress/`
  // (tickets, history) NO se ignora: se commitea. `.harness/tooling.json` se
  // declara explícito además de `.harness/` para que la intención sea visible.
  const gitignoreAdditions = unique([
    ...nonSourcePaths,
    'harness.config.local.json',
    'mcp.config.json',
    'feature_list.json',
    'progress/current.md',
    'progress/*/fails/*.draft.json',
    '.harness/',
    '.harness/tooling.json',
    '.claude/',
    '.opencode/',
    'AGENTS.md',
    'CLAUDE.md',
    'opencode.json',
  ]).filter(p => p !== 'progress' && !sourceExceptions.some(exception => pathMatches(p, exception)))

  const conflicts = []
  const pending = []
  const adoptions = []
  const sources = {
    'project.source_paths': explicitSource ? 'config' : 'git ls-files',
    'project.source_exceptions': 'defaults + config + lockfiles',
    'project.non_source_paths': 'defaults + config',
    'project.base_branch': base.source,
    'project.branch_source': branchSource.source,
    'project.merge_policy': mergePolicy.source,
  }

  if (base.conflict) {
    conflicts.push({
      field: 'project.base_branch',
      declared: base.conflict.declared,
      observed: base.conflict.observed,
      options: [base.conflict.declared, base.conflict.observed],
      reason: base.reason,
    })
    pending.push({
      field: 'project.base_branch',
      reason: base.reason,
      required: true,
      options: [base.conflict.declared, base.conflict.observed],
      current: base.conflict.declared,
      proposed: base.conflict.observed,
    })
  } else if (base.pending) {
    pending.push({
      field: 'project.base_branch',
      reason: 'No hay remoto ni rama principal observable; declará la base.',
      required: true,
      options: unique([...(facts.localBranches ?? []), 'main', 'master']),
      current: '',
      proposed: null,
    })
  } else if (base.adopt) {
    adoptions.push({ field: 'project.base_branch', value: base.value, source: base.source })
  }

  if (branchSource.pending) {
    pending.push({
      field: 'project.branch_source',
      reason: 'Hay remoto pero no está declarada la estrategia de creación de rama.',
      required: true,
      options: branchSource.options ?? ['origin', 'local'],
      current: '',
      proposed: branchSource.proposed ?? null,
    })
  } else if (branchSource.adopt) {
    adoptions.push({ field: 'project.branch_source', value: branchSource.value, source: branchSource.source })
  }

  if (newRoots.length > 0) {
    pending.push({
      field: 'project.source_paths',
      reason: `${newRoots.length} root(s) de directorio sin declarar`,
      required: false,
      options: newRoots,
      current: sourcePaths,
      proposed: unique([...sourcePaths, ...newRoots]),
    })
  }

  const warnings = [
    ...(facts.trackedIgnored?.length
      ? [`${facts.trackedIgnored.length} archivo(s) trackeados están en .gitignore: salen del índice`]
      : []),
    ...(facts.dirtyFiles?.length
      ? [`${facts.dirtyFiles.length} archivo(s) sin commitear; --apply exige --allow-dirty con require_clean_base`]
      : []),
    ...(classified.notes ? [String(classified.notes)] : []),
    ...(base.legacy ? ['project.default_branch es legado; se normaliza a base_branch al aplicar'] : []),
  ]

  return {
    // Valores efectivos (listos para escribir si se aplica).
    source_paths: sourcePaths,
    source_exceptions: sourceExceptions,
    non_source_paths: nonSourcePaths,
    base_branch: base.value ?? '',
    branch_source: branchSource.value ?? 'local',
    require_clean_base: project.require_clean_base !== false,
    merge_policy: mergePolicy.value,
    tooling_paths: TOOLING_GENERATED_PATHS,
    gitignore_additions: gitignoreAdditions,
    git_rm_cached: unique(gitRmCached),
    keep_tracked: unique(keepTracked),
    // Metadatos de decisión.
    new_roots: newRoots,
    conflicts,
    pending_decisions: pending,
    adoptions,
    sources,
    merge_policy_options: mergePolicy.options ?? null,
    merge_policy_auto: Boolean(mergePolicy.auto),
    warnings,
    classification: classified,
  }
}

// Compatibilidad: la forma plana que consumían tests y doctor.
export function buildSetupPlan(facts, options = {}) {
  return buildProposal(facts, options)
}

// ─── Drift ──────────────────────────────────────────────────────────────────

export function setupDrift(facts, plan, config = {}) {
  const project = config?.project ?? {}
  const drift = []
  if (!Array.isArray(project.source_paths) || project.source_paths.length === 0) {
    drift.push('harness.config.json no declara project.source_paths')
  } else if ((plan.new_roots ?? []).length > 0) {
    drift.push(
      `project.source_paths sin ${plan.new_roots.length} root(s) presente(s): ` +
      plan.new_roots.slice(0, 5).join(', ')
    )
  }
  if (!Array.isArray(project.non_source_paths) || project.non_source_paths.length === 0) {
    drift.push('harness.config.json no declara project.non_source_paths')
  }
  if (project.branch_source !== 'local' && project.branch_source !== 'origin') {
    drift.push('harness.config.json no declara project.branch_source (local|origin)')
  }
  const configuredBase = String(project.base_branch || project.default_branch || '').trim()
  const conflict = (plan.conflicts ?? []).find(c => c.field === 'project.base_branch')
  if (!configuredBase) {
    drift.push('harness.config.json no declara project.base_branch')
  } else if (conflict) {
    drift.push(
      `project.base_branch="${configuredBase}" no coincide con origin/HEAD="${conflict.observed}" ` +
      '(requiere decisión: harness setup)'
    )
  } else if (facts.remoteDefaultBranch && configuredBase !== facts.remoteDefaultBranch) {
    drift.push(
      `project.base_branch="${configuredBase}" no coincide con origin/HEAD="${facts.remoteDefaultBranch}"`
    )
  }
  if (project.default_branch) {
    drift.push('project.default_branch es legado; usa project.base_branch')
  }
  const configuredExceptions = Array.isArray(project.source_exceptions) ? project.source_exceptions : []
  const staleExceptions = configuredExceptions.filter(path => !plan.source_exceptions.includes(path))
  if (staleExceptions.length > 0) {
    drift.push(
      `project.source_exceptions tiene ${staleExceptions.length} ruta(s) inexistente(s): ` +
      staleExceptions.slice(0, 5).join(', ')
    )
  }
  const missingExceptions = (plan.source_exceptions ?? []).filter(path => !configuredExceptions.includes(path))
  if (missingExceptions.length > 0) {
    drift.push(
      `project.source_exceptions sin ${missingExceptions.length} ruta(s) presente(s): ` +
      missingExceptions.slice(0, 5).join(', ')
    )
  }
  const contradictory = (project.non_source_paths ?? [])
    .filter(path => (plan.source_exceptions ?? []).some(exception => pathMatches(path, exception)))
  if (contradictory.length > 0) {
    drift.push(
      `project.non_source_paths contradice source_exceptions: ${contradictory.slice(0, 5).join(', ')}`
    )
  }
  const existingLines = new Set(String(facts.gitignore ?? '').split(/\r?\n/).map(s => s.trim()).filter(Boolean))
  const missingIgnore = (plan.gitignore_additions ?? []).filter(p => !existingLines.has(p))
  if (missingIgnore.length > 0) drift.push(`.gitignore sin ${missingIgnore.length} entrada(s)`)
  if ((plan.git_rm_cached ?? []).length > 0) {
    drift.push(`${plan.git_rm_cached.length} archivo(s) non-source siguen trackeados`)
  }
  return drift
}
