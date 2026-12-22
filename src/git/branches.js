import simpleGit from 'simple-git'
import chalk from 'chalk'
import fsExtra from 'fs-extra'
import { readFile } from 'fs/promises'
import { join, dirname, resolve } from 'path'
import { spawnSync } from 'child_process'
import { randomBytes } from 'crypto'
import { loadProjectBoundary } from '../project/scope.js'
import { TOOLING_GENERATED_PATHS, readToolingManifest } from '../project/tooling.js'
import { ensureToolingAfterCheckout } from '../scaffold/toolingLifecycle.js'
import { isBookkeepingPath } from './paths.js'

// Escanea el árbol de trabajo por marcadores de conflicto (<<<<<<<) tras un
// pop/merge fallido. Un pop en conflicto los deja en disco en silencio y el
// siguiente comando revienta al parsear (caso real: feature_list.json).
// Retorna paths relativos con marcadores.
export async function findConflictMarkers(cwd = process.cwd()) {
  const git = simpleGit(cwd)
  if (!await git.checkIsRepo().catch(() => false)) return []
  const status = await git.status().catch(() => null)
  if (!status) return []
  const names = new Set([
    ...(status.modified ?? []),
    ...(status.created ?? []),
    ...((status.files ?? []).filter(f => f.working_dir === 'U').map(f => f.path)),
  ])
  const hits = []
  const { join } = await import('path')
  for (const p of names) {
    try {
      const text = await readFile(join(cwd, p), 'utf8')
      if (/^(<{7}|={7}|>{7})/m.test(text)) hits.push(p.replace(/\\/g, '/'))
    } catch { /* binario o ilegible: no es marcador */ }
  }
  return hits
}

// Archivos de estado que el CLI sabe fusionar sin criterio humano tras un
// `stash pop` en conflicto (misma regla que recover.js AUTO_RESOLVABLE +
// progress/current.md: puntero a la tarea activa, manda el trabajo vivo —
// misma regla que doctor.js repairFromStash).
// Cualquier otro archivo en conflicto queda para el humano.
export const AUTO_MERGEABLE_STATE = [
  'feature_list.json',
  'progress/history.md',
  'CHECKPOINTS.md',
  'progress/current.md',
]

export function isAutoMergeableState(path) {
  const norm = (path ?? '').replace(/\\/g, '/').replace(/^\.\//, '')
  return AUTO_MERGEABLE_STATE.includes(norm)
}

// Extrae la branch origen del mensaje `harness-auto-stash: dirty on X before checkout`.
export function parseStashOriginBranch(message) {
  // Acepta el formato nuevo (`harness-auto-stash:<id>: dirty on X`) y el
  // legacy (`harness-auto-stash: dirty on X`).
  const m = String(message ?? '').match(/harness-auto-stash(?::[^\s:]+)?:\s*dirty on (\S+) before checkout/)
  return m ? m[1] : null
}

export function parseStashId(message) {
  const m = String(message ?? '').match(/harness-auto-stash:([^\s:]+):\s*dirty on /)
  return m ? m[1] : null
}

// Fusiona los archivos de estado en conflicto tras un `stash pop` fallido.
// Usa los stages de git (`:2:` = HEAD/actual, `:3:` = stash/trabajo vivo) con
// las mismas reglas de recover.js: feature_list por jira_id (unión, el ticket
// origen manda para su entrada), history/checkpoints por unión append-only.
// Escribe + `git add` por cada archivo resuelto.
// Retorna { resolved: [], manual: [] } — manual = conflictos no-estado o
// ilegibles que quedan para el humano.
export async function autoResolveStashPopConflicts(cwd = process.cwd(), { ticketId = null } = {}) {
  const git = simpleGit(cwd)
  const unmergedRaw = await git.raw(['diff', '--name-only', '--diff-filter=U']).catch(() => '')
  const files = unmergedRaw.split('\n').map(s => s.trim()).filter(Boolean)
  if (files.length === 0) return { resolved: [], manual: [] }
  const { mergeFeatureLists, mergeHistories, mergeCheckpoints } = await import('./recover.js')
  const { default: fsExtra } = await import('fs-extra')
  const { join } = await import('path')
  const resolved = []
  const manual = []
  for (const f of files) {
    const norm = f.replace(/\\/g, '/')
    if (!isAutoMergeableState(norm)) { manual.push(f); continue }
    const [headRaw, stashRaw] = await Promise.all([
      git.raw(['show', `:2:${f}`]).catch(() => null),
      git.raw(['show', `:3:${f}`]).catch(() => null),
    ])
    if (headRaw === null || stashRaw === null) {
      // A-14: un DU en estado local (frontera aplicada) no tiene ambos lados.
      // - feature_list.json: la proyección local actual manda.
      // - progress/current.md: el handoff del stash (trabajo vivo) manda; si
      //   no hay stage 3, se conserva el working tree.
      if (LOCAL_STATE_PATHS.includes(norm)) {
        const current = await fsExtra.readFile(join(cwd, norm), 'utf8').catch(() => null)
        const preferred = norm === 'progress/current.md' && stashRaw !== null
          ? stashRaw
          : current
        const hasMarkers = preferred !== null && /^(<{7}|={7}|>{7})/m.test(preferred)
        if (preferred === null || hasMarkers) { manual.push(f); continue }
        if (norm.endsWith('.json')) {
          try { JSON.parse(preferred) } catch { manual.push(f); continue }
        }
        await fsExtra.writeFile(join(cwd, norm), preferred, 'utf8')
        const tracked = await git.raw(['ls-files', '--error-unmatch', '--', f]).catch(() => null)
        if (tracked) await git.add(f).catch(() => {})
        else await git.raw(['rm', '--cached', '-f', '--ignore-unmatch', '--', f]).catch(() => {})
        resolved.push(f)
        continue
      }
      manual.push(f)
      continue
    }
    try {
      let merged = null
      // Convención doctor.js: stash = trabajo vivo (ours), HEAD = base (theirs),
      // el ticket origen manda para su propia entrada; el resto es unión.
      if (norm === 'feature_list.json') {
        merged = JSON.stringify(
          mergeFeatureLists(JSON.parse(stashRaw || '[]'), JSON.parse(headRaw || '[]'), ticketId), null, 2) + '\n'
      } else if (norm === 'progress/history.md') {
        merged = mergeHistories(stashRaw, headRaw)
      } else if (norm === 'CHECKPOINTS.md') {
        merged = mergeCheckpoints(stashRaw, headRaw)
      } else if (norm === 'progress/current.md') {
        // Puntero a la tarea activa (no append-only, no fusionable por unión):
        // manda el trabajo vivo del stash (handoff más reciente). Misma regla
        // que doctor.js repairFromStash. Sin esto, cada approve merge choca en
        // current.md (handoff del ticket nuevo vs handoff stale de main).
        merged = stashRaw
      }
      if (merged === null) { manual.push(f); continue }
      if (norm.endsWith('.json')) JSON.parse(merged) // validar antes de escribir
      await fsExtra.writeFile(join(cwd, norm), merged, 'utf8')
      await git.add(f)
      resolved.push(f)
    } catch { manual.push(f) }
  }
  return { resolved, manual }
}

// Escanea una lista explícita de archivos (relativos a cwd) buscando
// marcadores de conflicto. A diferencia de findConflictMarkers (que parte de
// `git status`), este cubre archivos puntuales antes de un commit — evita
// fosilizar marcadores en la historia. Retorna los paths con marcadores.
export async function filesWithConflictMarkers(cwd = process.cwd(), files = []) {
  const { join } = await import('path')
  const hits = []
  for (const f of files ?? []) {
    try {
      const text = await readFile(join(cwd, f), 'utf8')
      if (/^(<{7}|={7}|>{7})/m.test(text)) hits.push(String(f).replace(/\\/g, '/'))
    } catch { /* inexistente o ilegible: no es marcador */ }
  }
  return hits
}

// Misma regla que start: origin/main > origin/master > main > master
export function detectDefaultBranch(branches) {
  if (branches.all.some(b => b.includes('origin/main'))) return 'main'
  if (branches.all.some(b => b.includes('origin/master'))) return 'master'
  if (branches.all.includes('main')) return 'main'
  return 'master'
}

// Rama base configurada o detectada. Un proyecto con master no debe quedar
// atado a main en PR/diff/checkout/tag.
export function resolveBaseBranch(branchSummary, configured = '') {
  const explicit = String(configured ?? '').trim()
  if (explicit) return explicit
  return detectDefaultBranch(branchSummary)
}

// Default real del remoto (A-02). `origin/HEAD` es la fuente autoritativa;
// si el clon no la tiene, se prueban las dos convenciones habituales. No usa
// red: solo refs locales del remoto.
export async function detectRemoteDefaultBranch(cwd = process.cwd()) {
  const git = simpleGit(cwd)
  if (!await git.checkIsRepo().catch(() => false)) return null
  const symbolic = await git.raw(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'])
    .catch(() => '')
  const fromSymbolic = String(symbolic).trim().replace(/^refs\/remotes\/origin\//, '')
  if (fromSymbolic) return fromSymbolic
  for (const candidate of ['main', 'master']) {
    const exists = await git.raw(['rev-parse', '--verify', `refs/remotes/origin/${candidate}`])
      .catch(() => null)
    if (exists) return candidate
  }
  return null
}

// Comparación pura (testeable) entre la base configurada y el default real.
// - missing: el proyecto no declara base_branch/default_branch.
// - mismatch: declara una base distinta de origin/HEAD.
// - missing-ref: declara una rama que no existe ni local ni en origin.
export function compareBaseBranch({
  configured = '',
  remoteDefault = null,
  localBranches = [],
  remoteBranches = [],
} = {}) {
  const value = String(configured ?? '').trim()
  if (!value) {
    return {
      ok: false,
      kind: 'missing',
      configured: null,
      remoteDefault,
      message: 'harness.config.json no declara project.base_branch',
    }
  }
  if (remoteDefault && value !== remoteDefault) {
    return {
      ok: false,
      kind: 'mismatch',
      configured: value,
      remoteDefault,
      message:
        `project.base_branch="${value}" no coincide con el default real ` +
        `del remoto (origin/HEAD → ${remoteDefault})`,
    }
  }
  const all = new Set([
    ...(localBranches ?? []),
    ...(remoteBranches ?? []),
  ])
  if (all.size > 0 && !all.has(value) && !all.has(`origin/${value}`)) {
    return {
      ok: false,
      kind: 'missing-ref',
      configured: value,
      remoteDefault,
      message: `project.base_branch="${value}" no existe ni local ni en origin`,
    }
  }
  return { ok: true, kind: 'ok', configured: value, remoteDefault, message: null }
}

// Estado real de la base configurada. Sin repo devuelve ok: el CLI opera
// igual (modo sin git) y no debe bloquear por una comprobación imposible.
export async function checkBaseBranch(cwd = process.cwd(), configured = '') {
  const git = simpleGit(cwd)
  if (!await git.checkIsRepo().catch(() => false)) {
    return { ok: true, kind: 'norepo', configured: configured || null, remoteDefault: null, message: null }
  }
  const remoteDefault = await detectRemoteDefaultBranch(cwd)
  const raw = await git.raw(['branch', '--all', '--format=%(refname:short)']).catch(() => '')
  // `git branch -a` puede devolver `origin/main` o `remotes/origin/main`
  // según versión; se normaliza a `origin/<rama>`.
  const all = raw.split('\n')
    .map(s => s.trim().replace(/^remotes\//, ''))
    .filter(Boolean)
  const localBranches = all.filter(b => !b.startsWith('origin/'))
  const remoteBranches = all.filter(b => b.startsWith('origin/'))
  return compareBaseBranch({ configured, remoteDefault, localBranches, remoteBranches })
}

// ¿Estamos parados en la branch del ticket? (puro chequeo, sin efectos)
export async function isTicketBranch(ticketId, cwd = process.cwd()) {
  try {
    return (await simpleGit(cwd).branchLocal()).current === ticketId
  } catch {
    return false
  }
}

// Estrategia de rama (HC-15). Puro: recibe el estado de la base y decide si
// se crea desde origin o local. Si origin ignoraría commits locales, bloquea.
export function resolveBranchSource({
  baseBranch = 'main',
  configured = 'local',
  localAhead = 0,
  localBehind = 0,
  hasOrigin = true,
  requireCleanBase = true,
} = {}) {
  const source = configured === 'origin' && hasOrigin ? 'origin' : 'local'
  if (source === 'origin' && requireCleanBase && localAhead > 0) {
    return {
      source,
      ref: `origin/${baseBranch}`,
      blocked: true,
      reason:
        `${baseBranch} local tiene ${localAhead} commit(s) no pusheado(s); ` +
        `crear desde origin/${baseBranch} los ignoraría.`,
    }
  }
  return {
    source,
    ref: source === 'origin' ? `origin/${baseBranch}` : baseBranch,
    blocked: false,
    warning: source === 'local' && localBehind > 0
      ? `${baseBranch} local está ${localBehind} commit(s) detrás de origin/${baseBranch}.`
      : null,
  }
}

// Stash temporal antes de cambiar de branch cuando el árbol está sucio.
// Sin esto, `git checkout <otra>` falla con "Your local changes would be
// overwritten" y el usuario queda atascado (caso real: tras approve merge
// el CLI deja bookkeeping sin commitear en main y resume/fail/approve
// sobre otro ticket explota). El stash se nombra con la branch origen para
// que `restoreStashOnReturn` lo recupere cuando volvamos a ella.
//
// Retorna { stashed: true, branch, message } si se guardó; { stashed: false }
// si el árbol estaba limpio o no es repo.
// Exportada para tests (la impureza es el spawn de git; el resto es puro).
// Archivos de infraestructura del proyecto que NO son "trabajo vivo" de un
// ticket: si un checkout los arrastra a un stash de la rama base, nunca se
// restauran (restoreStashOnReturn solo cubre ramas de ticket) y el proyecto
// pierde su config en silencio. Caso real: deploy.targets desapareció durante
// semanas porque un checkout en main lo stasheó.
export const AUTO_STASH_KEEP = [
  'harness.config.json',
  'harness.config.local.json',
  'mcp.config.json',
]

// Estado local del tablero y puntero de sesión. No son trabajo de rama:
// `feature_list.json` es una proyección local y `progress/current.md` apunta
// a la sesión activa. Stashearlos hacía que el pop chocara contra la frontera
// (untracked/ignorado) y podía revertir la proyección (A-14). Nunca entran al
// auto-stash; si quedaron en un stash viejo, `popStashWithAutoResolve` los
// restaura desde el working tree.
export const LOCAL_STATE_PATHS = [
  'feature_list.json',
  'progress/current.md',
]

// Registro de stashes del CLI por rama. Sin este registro, `restoreStashOnReturn`
// no restaura nada: los stashes viejos (texto `harness-auto-stash: dirty on X`)
// se consideran legacy y quedan para `harness stash apply` (A-15). El registro
// permite identificar la operación actual sin depender del texto ni del orden
// de `git stash list`.
export const STASH_STATE_FILE = 'harness-stash-state.json'
// Identidad de la sesión CLI actual. Un stash de otra sesión no se restaura
// automáticamente aunque el mensaje coincida (A-15).
export const STASH_SESSION_ID = randomBytes(8).toString('hex')
// Un registro más viejo que esto tampoco se restaura: se considera una sesión
// anterior. El stash queda disponible con `harness stash apply`.
export const STASH_RECORD_TTL_MS = 7 * 24 * 60 * 60 * 1000

// El registro vive dentro de `.git` (o del git-dir del worktree): es estado
// local del CLI, no debe aparecer en `git status` ni entrar en un stash.
async function stashStatePath(cwd) {
  const git = simpleGit(cwd)
  const rel = await git.raw(['rev-parse', '--git-path', STASH_STATE_FILE])
    .catch(() => `.git/${STASH_STATE_FILE}`)
  return resolve(cwd, String(rel).trim())
}

async function readStashState(cwd) {
  try {
    const file = await stashStatePath(cwd)
    const raw = JSON.parse((await fsExtra.readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  } catch {
    return {}
  }
}

async function writeStashState(cwd, state) {
  const file = await stashStatePath(cwd)
  await fsExtra.ensureDir(dirname(file))
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  await fsExtra.writeFile(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8')
  await fsExtra.rename(tmp, file).catch(async () => {
    await fsExtra.remove(file).catch(() => {})
    await fsExtra.rename(tmp, file)
  })
}

async function recordStash(cwd, branch, record) {
  const state = await readStashState(cwd)
  state[branch] = {
    ...record,
    session_id: record.session_id ?? STASH_SESSION_ID,
    created_at: record.created_at ?? new Date().toISOString(),
  }
  await writeStashState(cwd, state)
}

async function clearStashRecord(cwd, branch) {
  const state = await readStashState(cwd)
  if (!state[branch]) return
  delete state[branch]
  await writeStashState(cwd, state)
}

async function getStashRecord(cwd, branch) {
  const state = await readStashState(cwd)
  return state[branch] ?? null
}

// Dependencias y artefactos generados: nunca son "trabajo de ticket". Si el
// proyecto los tiene trackeados, sacarlos del stash evita arrastrar miles de
// entradas y borrar dependencias al restaurar (caso PRYE9Q2-18).
export const AUTO_STASH_EXCLUDE = [
  'node_modules',
  'test-results',
  'playwright-report',
  'coverage',
  'dist',
  'build',
  'target',
  '.next',
  '.cache',
]

export function isAutoStashExcluded(path) {
  const norm = String(path ?? '').replace(/\\/g, '/').replace(/^\.\//, '')
  return AUTO_STASH_EXCLUDE.some(item => norm === item || norm.startsWith(`${item}/`))
}

// Tooling global del CLI: prompts, wrappers y comandos de sesión. No es
// trabajo de un ticket; si el auto-stash lo saca del working tree, los
// subagentes leen el contrato viejo de la rama. Se mantiene en el árbol y,
// si el checkout choca por estos paths, se falla claro en vez de stashearlos.
export const PROTECTED_TOOLING_PATHS = [...TOOLING_GENERATED_PATHS]

export function isProtectedTooling(path, manifestPaths = []) {
  const norm = String(path ?? '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/$/, '')
  const tooling = [...PROTECTED_TOOLING_PATHS, ...(manifestPaths ?? [])]
  return [...AUTO_STASH_KEEP, ...tooling].some(item => {
    const base = item.replace(/\\/g, '/').replace(/\/$/, '')
    // Un directorio padre (`.claude/`) también contiene tooling protegido.
    return norm === base || norm.startsWith(`${base}/`) || base.startsWith(`${norm}/`)
  })
}

// Preflight de cierre de merge: detecta archivos que el auto-stash NO puede
// sacar del working tree (tooling protegido o artefactos generados) y que
// chocarían al volver a la rama base. También valida el JSON de bookkeeping y
// del bump. Si algo falla, el merge no debe iniciarse.
export async function findBaseCheckoutBlockers(baseBranch, cwd = process.cwd()) {
  const git = simpleGit(cwd)
  if (!await git.checkIsRepo().catch(() => false)) return { ok: true, blockers: [] }
  const status = await git.status().catch(() => null)
  if (!status) return { ok: true, blockers: [] }

  const norm = (p) => String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
  const baseRaw = await git.raw(['ls-tree', '-r', '--name-only', baseBranch]).catch(() => null)
  if (baseRaw === null) {
    return { ok: false, blockers: [{ path: baseBranch, reason: `no existe la rama base "${baseBranch}"` }] }
  }
  const baseFiles = new Set(baseRaw.split('\n').map(norm).filter(Boolean))
  const changedRaw = await git.raw(['diff', '--name-only', baseBranch, 'HEAD']).catch(() => '')
  const changedBetween = new Set(changedRaw.split('\n').map(norm).filter(Boolean))

  const files = status.files ?? []
  const dirty = new Set(files.map(f => norm(f.path)).filter(Boolean))
  const untracked = new Set(files.filter(f => f.index === '?' && f.working_dir === '?').map(f => norm(f.path)))
  const stagedNew = new Set(files.filter(f => f.index === 'A').map(f => norm(f.path)))
  const manifest = await readToolingManifest(cwd).catch(() => null)
  const manifestPaths = manifest?.paths ?? []
  // La frontera del proyecto también decide qué queda en el árbol: un path
  // declarado non-source no se stashea, así que el preflight debe tratarlo
  // como protegido igual que node_modules/dist.
  const boundary = await loadProjectBoundary(cwd).catch(() => null)
  const nonSourcePaths = (boundary?.nonSourcePaths ?? []).map(norm).filter(Boolean)
  const isKeptInTree = (path) =>
    isProtectedTooling(path, manifestPaths) ||
    isAutoStashExcluded(path) ||
    nonSourcePaths.some(base => path === base || path.startsWith(`${base}/`))

  const baseHas = (path) => baseFiles.has(path) ||
    [...baseFiles].some(f => f.startsWith(`${path}/`))
  const changed = (path) => changedBetween.has(path) ||
    [...changedBetween].some(f => f.startsWith(`${path}/`))

  const blockers = []
  for (const path of dirty) {
    // Lo que el auto-stash sí puede guardar no bloquea el checkout.
    if (!isKeptInTree(path)) continue
    if ((untracked.has(path) || stagedNew.has(path)) && baseHas(path)) {
      blockers.push({ path, reason: 'archivo no versionado que la rama base trackea' })
    } else if (!untracked.has(path) && changed(path)) {
      blockers.push({ path, reason: 'cambio local protegido que difiere de la rama base' })
    }
  }
  return { ok: blockers.length === 0, blockers }
}

export async function preflightMergeClosure(baseBranch, cwd = process.cwd(), { ticketId = null } = {}) {
  const base = await findBaseCheckoutBlockers(baseBranch, cwd)
  if (!base.ok) return base

  const { join } = await import('path')
  const problems = [...base.blockers]

  // feature_list.json es proyección local: si sigue trackeado, el cierre
  // dejaría el árbol sucio o lo commitearía. Se exige la migración una vez.
  if (ticketId) {
    try {
      const git = simpleGit(cwd)
      if (await git.checkIsRepo().catch(() => false)) {
        const tracked = await git.raw(['ls-files', '--error-unmatch', 'feature_list.json']).catch(() => null)
        if (tracked) {
          problems.push({
            path: 'feature_list.json',
            reason: 'está trackeado; es proyección local. Corre: harness setup --apply',
          })
        }
      }
    } catch { /* sin repo: el resto del preflight decide */ }
  }

  const required = ticketId
    ? [`progress/${ticketId}/state.json`]
    : ['feature_list.json']
  for (const file of [...required, 'package.json', 'harness.config.json', 'harness.config.local.json']) {
    try {
      const raw = await readFile(join(cwd, file), 'utf8')
      JSON.parse(raw.replace(/^\uFEFF/, ''))
    } catch (err) {
      if (err.code === 'ENOENT') {
        if (file === 'feature_list.json') {
          problems.push({ path: file, reason: 'falta el estado del tablero; no se puede cerrar el ticket' })
        } else if (file === `progress/${ticketId}/state.json`) {
          problems.push({ path: file, reason: 'falta el estado durable del ticket; no se puede cerrar el ticket' })
        }
        // package.json / configs locales son opcionales si no existen.
        continue
      }
      problems.push({ path: file, reason: `JSON inválido: ${err.message}` })
    }
  }
  return { ok: problems.length === 0, blockers: problems }
}

function countStashes(raw) {
  return String(raw ?? '').split('\n').filter(l => l.trim()).length
}

export async function stashDirtyTree(currentBranch, cwd = process.cwd(), { keepInfra = true, keepTooling = true, keepNonSource = true } = {}) {
  const git = simpleGit(cwd)
  if (!await git.checkIsRepo().catch(() => false)) return { stashed: false }
  const status = await git.status().catch(() => null)
  if (!status) return { stashed: false }
  const isDirty =
    (status.modified?.length ?? 0) > 0 ||
    (status.created?.length ?? 0) > 0 ||
    (status.deleted?.length ?? 0) > 0 ||
    (status.renamed?.length ?? 0) > 0 ||
    (status.not_added?.length ?? 0) > 0 ||
    (status.staged?.length ?? 0) > 0
  if (!isDirty) return { stashed: false }
  const id = `${Date.now().toString(36)}-${process.pid.toString(36)}-${randomBytes(3).toString('hex')}`
  const message = `harness-auto-stash:${id}: dirty on ${currentBranch} before checkout`
  const dirtyUnder = async (paths) => paths.length > 0 &&
    (await git.raw(['status', '--porcelain', '--', ...paths]).catch(() => '')).trim().length > 0
  const infraDirty = keepInfra ? await dirtyUnder(AUTO_STASH_KEEP) : false
  // Frontera del proyecto: todo lo declarado non-source (dependencias,
  // tooling, artefactos) queda en el árbol. No se stashea aunque git status
  // lo muestre sucio. Sin config se usan los defaults del CLI.
  const boundary = await loadProjectBoundary(cwd).catch(() => null)
  const manifest = await readToolingManifest(cwd).catch(() => null)
  const toolingPaths = [...PROTECTED_TOOLING_PATHS, ...(manifest?.paths ?? [])]
  const toolingDirty = keepTooling ? await dirtyUnder(toolingPaths) : false
  // Todo lo declarado non-source queda en el árbol. El estado local
  // (`feature_list.json`, `progress/current.md`) es local por definición y se
  // excluye siempre, incluso si la frontera no está declarada: no debe viajar
  // en un stash ni chocar al volver (A-14).
  const nonSourcePaths = (boundary?.nonSourcePaths ?? [])
    .map(p => String(p).replace(/\\/g, '/').replace(/\/+$/, ''))
    .filter(Boolean)
  const stateDirty = await dirtyUnder(LOCAL_STATE_PATHS)
  const nonSourceDirty = keepTooling && keepNonSource
    ? await dirtyUnder(nonSourcePaths.filter(p => !LOCAL_STATE_PATHS.includes(p)))
    : false
  // --include-untracked: cubrimos archivos nuevos (no rastreados) que el
  // checkout también se negaría a tocar. --keep-index: NO (queremos stash
  // completo, no parcial). Los paths protegidos quedan en el árbol: git solo
  // rechaza el checkout si la rama destino los cambia, y para ese caso
  // checkoutTicketBranch falla claro en vez de stashearlos.
  const kept = [
    ...(keepInfra ? AUTO_STASH_KEEP : []),
    ...(keepTooling ? toolingPaths : []),
    ...(keepTooling && keepNonSource ? nonSourcePaths : []),
    ...LOCAL_STATE_PATHS,
    ...AUTO_STASH_EXCLUDE,
  ]
  const before = await git.raw(['stash', 'list']).catch(() => '')
  const pathspec = kept.length > 0 ? ['--', '.', ...kept.map(f => `:(exclude)${f}`)] : []
  await git.raw(['stash', 'push', '-u', '-m', message, ...pathspec]).catch(() => {})
  const after = await git.raw(['stash', 'list']).catch(() => '')
  const created = countStashes(after) > countStashes(before)
  if (created) {
    const commit = (await git.raw(['rev-parse', '--verify', 'stash@{0}']).catch(() => '')).trim()
    // Si no se puede registrar, el stash queda como legacy (no se restaura
    // automáticamente) pero la operación no se aborta.
    await recordStash(cwd, currentBranch, { id, message, commit }).catch(() => {})
  }
  return {
    stashed: created,
    id,
    keptInfra: keepInfra && infraDirty,
    keptTooling: keepTooling && (toolingDirty || nonSourceDirty),
    keptState: stateDirty,
    branch: currentBranch,
    message,
  }
}

// Snapshot del estado local antes de un pop legacy. `feature_list.json` es la
// proyección local actual; debe sobrevivir aunque el stash traiga una copia
// vieja (A-14).
async function snapshotLocalState(cwd) {
  const snapshot = new Map()
  for (const rel of LOCAL_STATE_PATHS) {
    try {
      snapshot.set(rel, { exists: true, content: await readFile(join(cwd, rel), 'utf8') })
    } catch {
      snapshot.set(rel, { exists: false, content: null })
    }
  }
  return snapshot
}

// Stashes creados antes del fix pueden contener estado local trackeado. Git lo
// reinyecta en el índice y, si HEAD ya no lo tiene, aplica la copia vieja. Aquí
// se restaura la proyección actual y se destrackea: el working tree manda y el
// estado local nunca queda en el índice.
async function reconcileLegacyLocalStateAfterPop(cwd, snapshot, stashPaths) {
  const git = simpleGit(cwd)
  const { writeFile } = await import('fs/promises')
  const { join: joinPath } = await import('path')
  for (const rel of LOCAL_STATE_PATHS) {
    if (!stashPaths.has(rel)) continue
    const snap = snapshot.get(rel)
    let content = null
    if (rel === 'feature_list.json' && snap?.exists) {
      content = snap.content
    } else {
      // current.md: el handoff del stash es trabajo vivo; si no hay stage 3
      // (pop limpio), se usa el working tree.
      content = await git.raw(['show', `:3:${rel}`]).catch(() => null)
      if (content === null) content = await readFile(joinPath(cwd, rel), 'utf8').catch(() => null)
      if (content === null && snap?.exists) content = snap.content
    }
    if (content === null) continue
    if (/^(<{7}|={7}|>{7})/m.test(content)) {
      if (snap?.exists) content = snap.content
      else continue
    }
    if (rel.endsWith('.json')) {
      try { JSON.parse(content) } catch {
        if (snap?.exists) content = snap.content
        else continue
      }
    }
    await writeFile(joinPath(cwd, rel), content, 'utf8').catch(() => {})
    // Limpiar el índice (incluye estados unmerged A/DU) sin tocar el archivo.
    await git.raw(['reset', '-q', '--', rel]).catch(() => {})
    await git.raw(['rm', '--cached', '-f', '--ignore-unmatch', '--', rel]).catch(() => {})
  }
}

// ¿El contenido del stash ya está en el árbol? Se verifica el patch tracked
// con `git apply --reverse --check` y los untracked por contenido. No alcanza
// con mirar si el stash quedó en la lista: un pop puede fallar al restaurar un
// untracked y dejar el tracked aplicado.
async function stashAppliedState(cwd, ref, trackedPaths, untrackedPaths) {
  const git = simpleGit(cwd)
  let trackedApplied = true
  if (trackedPaths.length > 0) {
    const patch = await git.raw(['diff', `${ref}^1`, ref, '--', ...trackedPaths]).catch(() => '')
    if (patch.trim()) {
      const res = spawnSync('git', ['apply', '--reverse', '--check', '-'], {
        cwd,
        input: patch,
        encoding: 'utf8',
        windowsHide: true,
      })
      trackedApplied = res.status === 0
    }
  }
  const missing = []
  if (!trackedApplied) missing.push(...trackedPaths)
  for (const path of untrackedPaths) {
    const expected = await git.raw(['show', `${ref}^3:${path}`]).catch(() => null)
    let actual = null
    try { actual = await readFile(join(cwd, path), 'utf8') } catch { /* falta */ }
    if (expected === null || actual === null || expected !== actual) missing.push(path)
  }
  const all = trackedApplied && missing.length === 0
  return { all, trackedApplied, missing: [...new Set(missing)] }
}

// Pop del stash identificado por `match` (subcadena de `git stash list`, por
// defecto cualquier entrada harness-auto-stash) con verificación por estado
// real y auto-fusión de archivos de estado. Punto único para TODOS los pops
// del CLI: `git stash pop` en conflicto puede salir 0 dejando UU +
// marcadores con el stash conservado, así que jamás se confía en el exit
// code. `ticketId`: ticket que manda para su propia entrada en
// feature_list.json (por defecto el de la branch origen del stash).
// Silencioso: el llamador decide qué loguear.
// Retorna { ok:true, autoResolved:[] } o
// { ok:false, error, autoResolved:[], needsManual:[] }.
export async function popStashWithAutoResolve(cwd = process.cwd(), {
  ticketId = null,
  match = 'harness-auto-stash',
  ref: requestedRef = null,
} = {}) {
  const git = simpleGit(cwd)
  if (!await git.checkIsRepo().catch(() => false)) return { ok: false, error: 'norepo' }
  const list = await git.raw(['stash', 'list']).catch(() => '')
  const lines = list.split('\n')
  const ours = requestedRef
    ? lines.find(line => line.startsWith(requestedRef))
    : lines.find(line => line.includes(match))
  if (!ours) return { ok: false, error: 'no matching stash' }
  const ref = requestedRef || (ours.match(/^(stash@\{\d+\})/) ?? [])[1] || null
  const origin = parseStashOriginBranch(ours) ?? ticketId
  // A-14: leer el contenido del stash ANTES del pop; si trae estado local,
  // después se restaura la proyección actual y se destrackea.
  const trackedPaths = [
    ...new Set(
      (await git.raw(['stash', 'show', '--name-only', ...(ref ? [ref] : [])]).catch(() => ''))
        .split('\n').map(s => s.trim()).filter(Boolean)
    ),
  ]
  // `stash show` no lista el padre untracked; si existe, sus paths también
  // cuentan para reconciliar estado local.
  const untrackedPaths = ref
    ? [...new Set(
        (await git.raw(['ls-tree', '-r', '--name-only', `${ref}^3`]).catch(() => ''))
          .split('\n').map(s => s.trim()).filter(Boolean)
      )]
    : []
  const stashPaths = new Set([...trackedPaths, ...untrackedPaths])
  const localState = await snapshotLocalState(cwd)
  let popOk = true
  // Pop por ref explícita: si hay varios stashes, no tocar el del usuario.
  try { await git.raw(['stash', 'pop', ...(ref ? [ref] : [])]) } catch { popOk = false }
  await reconcileLegacyLocalStateAfterPop(cwd, localState, stashPaths).catch(() => {})
  const unmerged = async () =>
    (await git.raw(['diff', '--name-only', '--diff-filter=U']).catch(() => ''))
      .split('\n').map(s => s.trim()).filter(Boolean)
  const kept = async () =>
    (await git.raw(['stash', 'list']).catch(() => '')).split('\n').includes(ours)
  const dropOurs = async () => {
    const list2 = await git.raw(['stash', 'list']).catch(() => '')
    const ref2 = (list2.split('\n').find(l => l === ours || (ref && l.startsWith(ref)) || l.includes(match))?.match(/^(stash@\{\d+\})/) ?? [])[1]
      ?? (list2.split('\n').find(l => l.includes(match))?.match(/^(stash@\{\d+\})/) ?? [])[1]
    if (!ref2) return
    // Solo dropear si es el nuestro (match exacto), nunca el del usuario.
    const line2 = list2.split('\n').find(l => l.startsWith(ref2))
    if (line2 && line2.includes(match)) await git.raw(['stash', 'drop', ref2]).catch(() => {})
  }
  if (popOk && !(await kept())) {
    return { ok: true, autoResolved: [] }
  }
  if ((await unmerged()).length === 0) {
    // Si el stash solo traía estado local, reconciliarlo ya aplicó todo lo
    // que importaba: se puede dropear. Si traía más trabajo, se verifica el
    // contenido real antes de decidir: un pop puede fallar al restaurar un
    // untracked y dejar el tracked aplicado (o al revés).
    const onlyLocalState = stashPaths.size > 0 &&
      [...stashPaths].every(p => LOCAL_STATE_PATHS.includes(p))
    if (onlyLocalState) {
      await dropOurs()
      return { ok: true, autoResolved: [...LOCAL_STATE_PATHS].filter(p => stashPaths.has(p)) }
    }
    const applied = ref
      ? await stashAppliedState(cwd, ref, trackedPaths, untrackedPaths)
      : { all: false, missing: [...stashPaths] }
    if (applied.all) {
      await dropOurs()
      return { ok: true, autoResolved: [] }
    }
    const blockingMissing = applied.missing.filter(p => !isBookkeepingPath(p))
    if (blockingMissing.length === 0) {
      // Falta solo bookkeeping: el entregable está aplicado y el cierre puede
      // continuar. El stash se conserva para no perder esos artefactos.
      return {
        ok: true,
        status: 'partial',
        autoResolved: [],
        missing: applied.missing,
        keptStash: true,
      }
    }
    return {
      ok: false,
      status: 'partial',
      error: `stash pop incompleto; falta aplicar: ${blockingMissing.join(', ')}`,
      needsManual: blockingMissing,
      missing: applied.missing,
    }
  }
  let auto = { resolved: [], manual: [] }
  try {
    auto = await autoResolveStashPopConflicts(cwd, { ticketId: origin })
  } catch { /* cae al retorno manual */ }
  const still = await unmerged()
  if (auto.manual.length === 0 && still.length === 0) {
    // Contenido ya aplicado + staged: dropear el nuestro si quedó colgado.
    await dropOurs()
    if (!(await kept())) return { ok: true, autoResolved: auto.resolved }
  }
  const pending = [...new Set([...auto.manual, ...still])]
  return {
    ok: false,
    error: `conflicto en: ${pending.join(', ') || 'stash'}`,
    autoResolved: auto.resolved, needsManual: pending,
  }
}

// Restaura el stash automático cuando volvemos a la branch de origen.
// Idempotente: si no hay stash con nuestro marcador, no hace nada.
// Exportada para tests.
export async function restoreStashOnReturn(targetBranch, cwd = process.cwd()) {
  const git = simpleGit(cwd)
  if (!await git.checkIsRepo().catch(() => false)) return { restored: false }
  // A-15: solo se restaura el stash registrado para esta rama por una
  // operación del CLI. Los stashes viejos con el mismo texto son legacy y no
  // se tocan automáticamente; quedan para `harness stash apply <ref>`.
  const record = await getStashRecord(cwd, targetBranch)
  if (!record?.id) return { restored: false, reason: 'sin stash registrado para la rama' }
  // Un ticket paused es una excepción deliberada: su trabajo debe recuperarse
  // al hacer `harness resume`, aunque el stash lo haya creado otra sesión.
  let pausedTicket = false
  if (record.session_id !== STASH_SESSION_ID) {
    try {
      const { getByJiraId } = await import('../state/featureList.js')
      const feature = await getByJiraId(targetBranch, cwd)
      pausedTicket = feature?.status === 'paused'
    } catch { /* sin feature_list: se aplica la regla de sesión */ }
    if (!pausedTicket) {
      await clearStashRecord(cwd, targetBranch)
      return { restored: false, reason: 'stash registrado de otra sesión CLI' }
    }
  }
  const createdAt = Date.parse(record.created_at ?? '')
  if (!pausedTicket && Number.isFinite(createdAt) && Date.now() - createdAt > STASH_RECORD_TTL_MS) {
    await clearStashRecord(cwd, targetBranch)
    return { restored: false, reason: 'stash registrado de una sesión anterior' }
  }
  const list = await git.raw(['stash', 'list', '--format=%gd%x09%H%x09%gs']).catch(() => '')
  const line = list.split('\n').find(item =>
    item.includes(record.id) || (record.commit && item.includes(record.commit))
  )
  if (!line) {
    await clearStashRecord(cwd, targetBranch)
    return { restored: false, reason: 'el stash registrado ya no existe' }
  }
  const ref = line.split('\t')[0]
  const res = await popStashWithAutoResolve(cwd, {
    ticketId: targetBranch,
    match: record.id,
    ref,
  })
  if (res.ok) {
    await clearStashRecord(cwd, targetBranch)
    if ((res.autoResolved ?? []).length > 0) {
      console.log(chalk.gray(
        `  [git] stash pop chocó pero el estado se auto-fusionó (${res.autoResolved.join(', ')}) — sigo`
      ))
    }
    return { restored: true, branch: targetBranch, autoResolved: res.autoResolved ?? [] }
  }
  if ((res.autoResolved ?? []).length > 0) {
    console.log(chalk.gray(`  [git] auto-fusionado: ${res.autoResolved.join(', ')}`))
  }
  console.log(chalk.yellow(
    `  ⚠ El pop del stash chocó en ${(res.needsManual ?? []).join(', ') || 'archivos'} — ` +
    `tu trabajo está a salvo en git stash list, resuélvelo a mano (o: harness doctor --fix)`
  ))
  return {
    restored: false, branch: targetBranch, error: res.error,
    autoResolved: res.autoResolved ?? [], needsManual: res.needsManual ?? [],
  }
}

// Deja el cwd parado en la branch del ticket (crear desde base si no existe).
// Retorna { action, branch, stashed?, restored?, base? }.
// - 'norepo': no es repo git — sin nada que cambiar, el flujo sigue.
// - 'already': ya estamos en la branch del ticket.
// - 'checkout': la branch existía y se hizo checkout.
// - 'created': la branch se creó desde base.
// - 'from': branch desde la que se hizo checkout (para diagnóstico).
//
// Si el árbol está sucio al cambiar, se hace stash automático y se restaura
// cuando volvamos a la branch de origen (vía `restoreStashOnReturn`).
// El que llama decide qué hacer con un fallo de restore (no es bloqueante).
//
// fromRef (opcional): ref remota fresca (ej. 'origin/main' tras fetch) para
// crear la branch. Sin esto, una base local desactualizada garantiza
// conflictos futuros en el PR — prevención, no reacción.
export async function checkoutTicketBranch(ticketId, cwd = process.cwd(), fromRef = null, baseBranch = null) {
  const git = simpleGit(cwd)
  if (!await git.checkIsRepo().catch(() => false)) {
    return { action: 'norepo', branch: ticketId }
  }
  const branches = await git.branchLocal()
  if (branches.current === ticketId) {
    // Ya estamos en la rama: recuperar su trabajo vivo pendiente (idempotente).
    const pending = await restoreStashOnReturn(ticketId, cwd).catch(() => ({ restored: false }))
    await ensureToolingAfterCheckout(cwd).catch(err => {
      console.log(chalk.yellow(`  ⚠ No se pudo regenerar tooling: ${err.message}. Corre: harness regenerate-agents`))
    })
    return { action: 'already', branch: ticketId, restored: pending.restored ?? false }
  }
  const fromBranch = branches.current

  // Si hay marcadores sin resolver (de un pop/merge previo), no stashear
  // encima ni cambiar de branch a ciegas: eso composta el daño (el stash
  // guardaría el archivo CON marcadores). Fallar claro con la ruta de salida.
  const blocked = await findConflictMarkers(cwd).catch(() => [])
  if (blocked.length > 0) {
    throw new Error(
      `Hay un merge/stash sin resolver (${blocked.join(', ')}). ` +
      `Resuélvelo (o corre: harness doctor --fix) y re-corre.`
    )
  }

  // A-14: el estado local no se stashea. Si sigue trackeado y modificado
  // (proyecto legado sin frontera aplicada), el checkout podría pisarlo o
  // dejar un DU. Se falla claro antes de tocar nada.
  {
    const trackedState = await git.raw(['ls-files', '--', ...LOCAL_STATE_PATHS]).catch(() => '')
    const dirtyState = await git.raw(['status', '--porcelain', '--', ...LOCAL_STATE_PATHS]).catch(() => '')
    if (trackedState.trim() && dirtyState.trim()) {
      throw new Error(
        `No se puede cambiar a ${ticketId}: ${LOCAL_STATE_PATHS.join(', ')} están trackeados y ` +
        `modificados. Son estado local, no trabajo de rama. Aplica la frontera una vez ` +
        `(harness setup --apply) o commitea/descarta el cambio, y re-corre.`
      )
    }
  }

  // La config compartida nunca se stashea. Si está sucia y la rama destino
  // trae otra versión, el checkout fallaría y el reintento viejo la perdía en
  // un stash que nadie restaura. Se falla claro ANTES de tocar nada.
  {
    const status = await git.status().catch(() => null)
    const configDirty = (status?.files ?? []).some(f => f.path === 'harness.config.json')
    if (configDirty) {
      const base = baseBranch || detectDefaultBranch(branches)
      const targetRef = branches.all.includes(ticketId) ? ticketId : (fromRef || base)
      const targetBlob = await git.raw(['rev-parse', `${targetRef}:harness.config.json`]).catch(() => null)
      const currentBlob = await git.raw(['hash-object', 'harness.config.json']).catch(() => null)
      const trackedHere = await git.raw(['ls-files', '--error-unmatch', 'harness.config.json']).catch(() => null)
      const conflict = targetBlob
        ? (currentBlob && currentBlob.trim() !== targetBlob.trim())
        : Boolean(trackedHere)
      if (conflict) {
        throw new Error(
          `No se puede cambiar a ${ticketId}: harness.config.json tiene cambios locales ` +
          `y ${targetRef} trae otra versión. El CLI no stashea la config para no perder ` +
          `deploy.targets. Commitea/mergea la config o mueve los overrides locales a ` +
          `harness.config.local.json y re-corre.`
        )
      }
    }
  }

  // Stash del trabajo sucio antes de cambiar (idempotente: si está limpio, no hace nada)
  const stashResult = await stashDirtyTree(fromBranch, cwd)

  // El trabajo vivo de la rama DESTINO se restaura acá, después del checkout.
  // Los llamadores lo hacían ANTES de cambiar de rama y eso aplicaba el stash
  // de un ticket sobre la rama actual (ping-pong de trabajo entre stashes).
  const settleDestination = async (res) => {
    const pending = await restoreStashOnReturn(ticketId, cwd).catch(() => ({ restored: false }))
    return { ...res, restored: pending.restored ?? false }
  }

  const doCheckout = async () => {
    if (branches.all.includes(ticketId)) {
      const base = baseBranch || detectDefaultBranch(branches)
      const compareRef = fromRef && await git.raw(['rev-parse', '--verify', fromRef]).catch(() => null)
        ? fromRef
        : base
      const baseSha = await git.raw(['rev-parse', '--verify', compareRef]).catch(() => null)
      const ticketSha = await git.raw(['rev-parse', '--verify', ticketId]).catch(() => null)
      if (baseSha && ticketSha) {
        const mergeBase = await git.raw(['merge-base', compareRef, ticketId]).catch(() => null)
        if (!mergeBase || String(mergeBase).trim() !== String(baseSha).trim()) {
          throw new Error(
            `La branch ${ticketId} ya existe pero no comparte la base ${compareRef}. ` +
            'El CLI no la reutiliza para evitar discovery sobre un árbol viejo. ' +
            `Renombra/borra ${ticketId} o mergea ${compareRef} en ella y re-corre.`
          )
        }
        const behind = parseInt(
          String(await git.raw(['rev-list', '--count', `${ticketId}..${compareRef}`]).catch(() => '0')).trim(),
          10
        ) || 0
        if (behind > 0) {
          throw new Error(
            `La branch ${ticketId} está ${behind} commit(s) detrás de ${compareRef}. ` +
            'El CLI no la reutiliza para evitar discovery sobre un árbol incompleto. ' +
            `Mergea/rebasea ${compareRef} en ${ticketId} o renombra/borra la branch y re-corre.`
          )
        }
      }
      await git.checkout(ticketId)
      return {
        action: 'checkout',
        branch: ticketId,
        from: fromBranch,
        stashed: stashResult.stashed,
        stashedMessage: stashResult.message,
      }
    }
    const base = baseBranch || detectDefaultBranch(branches)
    // Base fresca si el llamador la trae (post-fetch): evita arrancar
    // desactualizado. Verificar que el ref existe antes de usarlo.
    let createFrom = base
    if (fromRef) {
      const ok = await git.raw(['rev-parse', '--verify', fromRef]).catch(() => null)
      if (ok) createFrom = fromRef
    }
    if (branches.current !== base && createFrom === base) await git.checkout(base)
    await git.checkoutBranch(ticketId, createFrom)
    return {
      action: 'created',
      branch: ticketId,
      base: createFrom,
      from: base,
      stashed: stashResult.stashed,
      stashedMessage: stashResult.message,
    }
  }

  const toolingError = () => new Error(
    `No se pudo cambiar a ${ticketId}: hay cambios sin commitear en tooling ` +
    `protegido (${PROTECTED_TOOLING_PATHS.join(', ')}). Commitea o descarta ` +
    `esos cambios; el CLI no los stashea para no dejar a los agentes con prompts viejos.`
  )

  const configError = (err) => new Error(
    `No se pudo cambiar a ${ticketId}: harness.config.json no puede stashearse y la rama ` +
    `destino lo modifica. El CLI no toca la config para no perder deploy.targets. ` +
    `Commitea/mergea harness.config.json o mueve los overrides a harness.config.local.json. ` +
    `Detalle: ${err?.message ?? 'checkout rechazado'}`
  )

  const stateError = (err) => new Error(
    `No se pudo cambiar a ${ticketId}: ${LOCAL_STATE_PATHS.join(', ')} son estado local y ` +
    `la rama destino los modifica. El CLI no los stashea (A-14). ` +
    `Aplica la frontera con harness setup --apply o commitea/descarta el cambio. ` +
    `Detalle: ${err?.message ?? 'checkout rechazado'}`
  )

  try {
    const res = await settleDestination(await doCheckout())
    await ensureToolingAfterCheckout(cwd).catch(err => {
      console.log(chalk.yellow(`  ⚠ No se pudo regenerar tooling: ${err.message}. Corre: harness regenerate-agents`))
    })
    return res
  } catch (err) {
    // Si el checkout falló y habíamos stasheado, restauramos antes de lanzar.
    if (stashResult.stashed) {
      await restoreStashOnReturn(fromBranch, cwd).catch(() => {})
    }
    if (stashResult.keptTooling) throw toolingError()
    if (stashResult.keptInfra) throw configError(err)
    if (stashResult.keptState) throw stateError(err)
    throw err
  }
}

// Restaura el trabajo pendiente de la rama ACTUAL (si el CLI la stasheó al
// salir y nadie volvió por un comando de ticket). Cierra el agujero de la rama
// base: `harness deploy`/`deploy-config` recuperan la config sola.
export async function restoreCurrentBranchStash(cwd = process.cwd()) {
  const git = simpleGit(cwd)
  if (!await git.checkIsRepo().catch(() => false)) return { restored: false }
  const cur = (await git.revparse(['--abbrev-ref', 'HEAD']).catch(() => '')).trim()
  if (!cur || cur === 'HEAD') return { restored: false }
  return restoreStashOnReturn(cur, cwd)
}

// Restaura el stash de la branch de origen si existe. Pensado para llamarse
// al inicio de cualquier comando que cambie de branch y quiera que, cuando
// el usuario vuelva manualmente a la branch previa, sus cambios sigan ahí.
export async function restoreStashOnReturnForBranch(branch, cwd = process.cwd()) {
  return restoreStashOnReturn(branch, cwd)
}

// Log estándar del resultado de checkout (una línea, o silencio si already)
export function logCheckout(res) {
  if (res.restored) {
    console.log(chalk.gray(`  [git] trabajo pendiente de ${res.branch} restaurado desde stash`))
  }
  if (res.stashed) {
    console.log(chalk.gray(
      `  [git] stash automático: ${res.stashedMessage ?? 'dirty tree preservado'} ` +
      `(se restaura al volver a ${res.from})`
    ))
  }
  if (res.action === 'created') console.log(chalk.green(`  ✓ Branch ${res.branch} creada desde ${res.base}`))
  else if (res.action === 'checkout') console.log(chalk.gray(`  [git] checkout ${res.branch}`))
  else if (res.action === 'norepo') console.log(chalk.gray('  [git] sin repo — omito checkout'))
}
