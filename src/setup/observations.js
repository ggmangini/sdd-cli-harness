import fsExtra from 'fs-extra'
import { join } from 'path'
import simpleGit from 'simple-git'
import { createHash } from 'crypto'
import { normalizeProjectPath } from '../project/scope.js'
import { detectRemoteDefaultBranch } from '../git/branches.js'

const { pathExists, readFile } = fsExtra

export const SETUP_DIR = '.harness/setup'
export const FACTS_FILE = `${SETUP_DIR}/facts.json`
export const PLAN_FILE = `${SETUP_DIR}/plan.json`

const LOCKFILES = [
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'npm-shrinkwrap.json',
  'poetry.lock',
  'Pipfile.lock',
  'Cargo.lock',
  'go.sum',
  'composer.lock',
  'Gemfile.lock',
]

const MANIFESTS = [
  'package.json',
  'pyproject.toml',
  'Pipfile',
  'requirements.txt',
  'Cargo.toml',
  'go.mod',
  'composer.json',
  'Gemfile',
  'Dockerfile',
  'docker-compose.yml',
  'docker-compose.yaml',
  'harness.config.json',
]

export function splitLines(raw) {
  return String(raw ?? '').split(/\r?\n/).map(s => s.trim()).filter(Boolean)
}

export function topLevelOf(path) {
  const norm = normalizeProjectPath(path)
  const idx = norm.indexOf('/')
  return idx === -1 ? '.' : norm.slice(0, idx + 1)
}

export function isHiddenRoot(root) {
  return root.startsWith('.') && root !== '.'
}

export function sha256(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? {})
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export function configDigest(config) {
  return sha256(config ?? {})
}

// Huella de los hechos que pueden invalidar un plan. No incluye timestamps ni
// el contenido de config (que tiene su propio hash).
export function factsDigest(facts = {}) {
  return sha256({
    isRepo: Boolean(facts.isRepo),
    tracked: facts.tracked ?? [],
    presentFiles: facts.presentFiles ?? [],
    trackedIgnored: facts.trackedIgnored ?? [],
    ignoredStatus: facts.ignoredStatus ?? [],
    // `dirtyFiles` es transitorio (el propio apply lo cambia): no debe
    // invalidar un plan revisado. El guard de árbol sucio se evalúa aparte.
    gitignore: facts.gitignore ?? '',
    lockfiles: facts.lockfiles ?? [],
    manifests: facts.manifests ?? [],
    remoteDefaultBranch: facts.remoteDefaultBranch ?? null,
    localBranches: facts.localBranches ?? [],
    hasOrigin: Boolean(facts.hasOrigin),
    hasLocalConfig: Boolean(facts.hasLocalConfig),
  })
}

// ─── Recolección de hechos ──────────────────────────────────────────────────
// Solo observa. No decide ni escribe config.

export async function collectSetupFacts(cwd = process.cwd()) {
  const git = simpleGit(cwd)
  const isRepo = await git.checkIsRepo().catch(() => false)
  const tracked = isRepo ? splitLines(await git.raw(['ls-files']).catch(() => '')) : []
  const trackedIgnored = isRepo
    ? splitLines(await git.raw(['ls-files', '-ci', '--exclude-standard']).catch(() => ''))
    : []
  // Archivos presentes aunque no estén trackeados: source_exceptions no debe
  // declarar rutas que ya no existen (A-08).
  const presentFiles = isRepo
    ? splitLines(await git.raw(['ls-files', '--cached', '--others', '--exclude-standard']).catch(() => ''))
    : []
  const ignoredStatus = isRepo
    ? splitLines(await git.raw(['status', '--porcelain', '--ignored']).catch(() => ''))
      .filter(line => line.startsWith('!!'))
      .map(line => normalizeProjectPath(line.slice(3)))
    : []
  // `--apply` exige árbol limpio si require_clean_base (A-10). Se guardan los
  // paths para que el error sea accionable; el plan se calcula igual. Los
  // artefactos locales sin trackear (`.harness/`, config local, mcp) no
  // cuentan como trabajo pendiente: el propio `--check` los escribe.
  const LOCAL_ARTIFACTS = [
    '.harness/',
    '.claude/',
    '.opencode/',
    'harness.config.local.json',
    'mcp.config.json',
    'feature_list.json',
    'progress/current.md',
  ]
  const dirtyFiles = isRepo
    ? splitLines(await git.raw(['status', '--porcelain']).catch(() => ''))
      .map(line => ({
        code: line.slice(0, 2),
        path: normalizeProjectPath(line.slice(3)),
      }))
      .filter(({ code, path }) => {
        if (!path) return false
        if (code !== '??') return true
        return !LOCAL_ARTIFACTS.some(artifact => path === artifact.replace(/\/$/, '') || path.startsWith(artifact))
      })
      .map(({ path }) => path)
    : []
  const gitignore = await pathExists(join(cwd, '.gitignore'))
    ? await readFile(join(cwd, '.gitignore'), 'utf8').catch(() => '')
    : ''

  const roots = new Map()
  for (const file of tracked) {
    const root = topLevelOf(file)
    if (!roots.has(root)) roots.set(root, { root, count: 0, sample: [] })
    const entry = roots.get(root)
    entry.count++
    if (entry.sample.length < 5) entry.sample.push(file)
  }

  const remotes = isRepo
    ? splitLines(await git.raw(['remote']).catch(() => ''))
    : []
  const localBranches = isRepo
    ? splitLines(await git.raw(['branch', '--format=%(refname:short)']).catch(() => ''))
    : []

  const present = new Set(tracked)
  return {
    isRepo,
    tracked,
    presentFiles,
    trackedIgnored,
    ignoredStatus,
    dirtyFiles,
    gitignore,
    roots: [...roots.values()].sort((a, b) => a.root.localeCompare(b.root)),
    lockfiles: LOCKFILES.filter(f => present.has(f)),
    manifests: MANIFESTS.filter(f => present.has(f)),
    remoteDefaultBranch: await detectRemoteDefaultBranch(cwd).catch(() => null),
    localBranches,
    hasOrigin: remotes.includes('origin'),
    hasLocalConfig: await pathExists(join(cwd, 'harness.config.local.json')),
  }
}

// Observaciones persistibles: resumen + hashes para detectar staleness.
export function buildObservations(facts, config) {
  return {
    generated_at: new Date().toISOString(),
    config_sha256: configDigest(config),
    facts_sha256: factsDigest(facts),
    is_repo: Boolean(facts.isRepo),
    remote_present: Boolean(facts.hasOrigin),
    remote_default_branch: facts.remoteDefaultBranch ?? null,
    local_branches: facts.localBranches ?? [],
    tracked_count: (facts.tracked ?? []).length,
    dirty_count: (facts.dirtyFiles ?? []).length,
    has_local_config: Boolean(facts.hasLocalConfig),
  }
}
