import { parseVersion } from '../release/versioning.js'

export const RELEASE_TARGET = 'repo-release'
const OPERATIONS = new Set(['no_change', 'set', 'increment', 'pin', 'tag_current', 'external_upgrade'])

function targetConfig(targets, id) {
  return targets?.[id] ?? (id === RELEASE_TARGET ? { owner: 'cli' } : null)
}

function normalizedFile(value) {
  return String(value ?? '').replace(/\\/g, '/').replace(/^\.\//, '').trim()
}

function isVersionValue(value) {
  return Boolean(parseVersion(String(value ?? '').trim()))
}

function decideRepoRelease(discovery, targets) {
  const explicit = (discovery?.version_decisions ?? []).find(item =>
    String(item?.target ?? '').trim() === RELEASE_TARGET
  )
  const release = discovery?.release
  const releaseReason = String(release?.reason ?? '').trim() || 'release decision'
  if (explicit) {
    return {
      target: RELEASE_TARGET,
      operation: explicit.operation,
      part: explicit.part,
      value: explicit.value,
      reason: explicit.reason,
      source: 'discovery.version_decisions',
      owner: 'cli',
      explicit: true,
    }
  }
  if (release && release.bump && release.bump !== 'none') {
    return {
      target: RELEASE_TARGET,
      operation: 'increment',
      part: release.bump,
      reason: releaseReason,
      source: 'discovery.release',
      owner: 'cli',
      explicit: false,
    }
  }
  return {
    target: RELEASE_TARGET,
    operation: 'no_change',
    reason: releaseReason,
    source: 'discovery.release',
    owner: 'cli',
    explicit: false,
  }
}

export function normalizeVersionDecisions(discovery = {}, targets = {}) {
  const decisions = []
  const issues = []
  const repo = decideRepoRelease(discovery, targets)
  const seen = new Set()

  const validate = (decision, index = null) => {
    const label = index === null ? 'repo-release' : `version_decisions[${index}]`
    const target = String(decision.target ?? '').trim()
    if (!target) {
      issues.push(`${label} no declara target`)
      return null
    }
    if (seen.has(target)) {
      issues.push(`${label}: target duplicado: ${target}`)
      return null
    }
    if (!OPERATIONS.has(decision.operation)) {
      issues.push(`${label} operation inválida: ${decision.operation}`)
      return null
    }
    if (!String(decision.reason ?? '').trim()) {
      issues.push(`${label} no declara reason`)
      return null
    }
    const cfg = targetConfig(targets, target)
    if (!cfg) {
      issues.push(`${label} target desconocido: ${target}`)
      return null
    }
    const owner = cfg.owner ?? (target === RELEASE_TARGET ? 'cli' : 'project')
    if (target === RELEASE_TARGET && owner !== 'cli') {
      issues.push(`${label}: repo-release debe ser owner cli`)
      return null
    }
    if (target !== RELEASE_TARGET && owner === 'cli') {
      issues.push(`${label}: target no-release no puede ser owner cli`)
      return null
    }
    if (decision.operation === 'external_upgrade' && !['external', 'project'].includes(owner)) {
      issues.push(`${label} external_upgrade requiere owner external/project`)
      return null
    }
    if (decision.operation === 'external_upgrade' && target === RELEASE_TARGET) {
      issues.push(`${label}: external_upgrade no aplica a repo-release`)
      return null
    }
    if (decision.operation === 'increment' && !['patch', 'minor', 'major'].includes(decision.part)) {
      issues.push(`${label} increment requiere part patch|minor|major`)
      return null
    }
    if (['set', 'pin'].includes(decision.operation) && !isVersionValue(decision.value)) {
      issues.push(`${label} ${decision.operation} requiere value semver`)
      return null
    }
    if (['no_change', 'tag_current'].includes(decision.operation) && decision.value !== undefined) {
      issues.push(`${label} ${decision.operation} no acepta value`)
      return null
    }
    if (target !== RELEASE_TARGET && ['project', 'external'].includes(owner) &&
      !String(cfg.executor ?? '').trim() && !String(cfg.source ?? '').trim()) {
      issues.push(`${label} target ${owner} requiere executor o source`)
      return null
    }
    seen.add(target)
    return {
      ...decision,
      target,
      owner,
      executor: cfg.executor ?? null,
      source_file: cfg.source ?? null,
    }
  }

  const repoDecision = validate(repo)
  if (repoDecision) decisions.push(repoDecision)

  // Si release legacy y una decisión explícita de repo-release coexisten,
  // deben ser compatibles. La explícita gana; el legado no puede contradecirla.
  if (repo.explicit && discovery?.release?.bump && discovery.release.bump !== 'none') {
    const compatible = repo.operation === 'increment' && repo.part === discovery.release.bump
    if (!compatible) {
      issues.push(
        'discovery.release y version_decisions.repo-release difieren: ' +
        `release.bump=${discovery.release.bump}, repo-release=${repo.operation}${repo.part ? `/${repo.part}` : ''}`
      )
    }
  }

  for (const [index, decision] of (discovery?.version_decisions ?? []).entries()) {
    if (!decision || typeof decision !== 'object') {
      issues.push(`version_decisions[${index}] no es un objeto`)
      continue
    }
    const target = String(decision.target ?? '').trim()
    if (target === RELEASE_TARGET) continue
    const normalized = validate(decision, index)
    if (normalized) decisions.push(normalized)
  }

  return {
    decisions,
    issues,
    releaseTarget: RELEASE_TARGET,
    repoRelease: decisions.find(decision => decision.target === RELEASE_TARGET) ?? null,
  }
}

// Un cambio en un archivo de versión declarado debe tener una decisión para su
// target. Así un ticket no bumpea la app o el release "de paso".
export function versionChangeIssues({
  impl = {},
  discovery = {},
  targets = {},
  versioning = {},
  files = null,
} = {}) {
  const changed = Array.isArray(files)
    ? files.map(normalizedFile).filter(Boolean)
    : (impl?.files_modified ?? []).map(normalizedFile).filter(Boolean)
  if (changed.length === 0) return []
  const normalized = normalizeVersionDecisions(discovery, targets)
  const decisionTargets = new Set(normalized.decisions
    .filter(decision => decision.operation !== 'no_change')
    .map(decision => decision.target))
  const issues = []

  const repoSource = normalizedFile(versioning?.file ?? 'package.json')
  if (changed.includes(repoSource) && !decisionTargets.has(RELEASE_TARGET)) {
    issues.push(
      `${repoSource} fue modificado sin una decisión repo-release que cambie la versión`
    )
  }

  for (const [target, cfg] of Object.entries(targets ?? {})) {
    if (target === RELEASE_TARGET) continue
    const source = normalizedFile(cfg?.source)
    if (!source || !changed.includes(source)) continue
    if (!decisionTargets.has(target)) {
      issues.push(
        `${source} fue modificado sin una decisión de versión para target "${target}"`
      )
    }
  }
  return issues
}
