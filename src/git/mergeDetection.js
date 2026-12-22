import simpleGit from 'simple-git'
import { detectRemoteDefaultBranch } from './branches.js'
import { isBookkeepingPath } from './paths.js'

// ─── Detección de merge sin estado local ─────────────────────────────────────
// Si `progress/<ticket>/state.json` se perdió (clon nuevo, limpieza, cambio de
// máquina), el cierre no puede depender de la memoria local. Estas funciones
// reconstruyen la verdad desde GitHub (findMergedPR) o, como fallback, desde
// git: una branch ya contenida en la base o un commit que menciona el ticket.

function normalizeBranch(name) {
  return String(name ?? '').replace(/^origin\//, '').trim()
}

// Base real para detectar el merge. Prioridad:
//   1. project.base_branch explícito;
//   2. origin/HEAD (soporta develop/trunk, no solo main/master);
//   3. main/master locales como último recurso.
export async function resolveDetectionBase(cwd = process.cwd(), baseBranch = null) {
  const explicit = String(baseBranch ?? '').trim()
  if (explicit) return explicit
  const remoteDefault = await detectRemoteDefaultBranch(cwd).catch(() => null)
  if (remoteDefault) return remoteDefault
  const git = simpleGit(cwd)
  const branches = await git.branchLocal().catch(() => ({ all: [] }))
  if (branches.all.includes('main')) return 'main'
  if (branches.all.includes('master')) return 'master'
  return 'main'
}

// Actualiza origin/<base> antes de reconciliar. Sin esto, un PR mergeado
// después del último fetch queda invisible y el cierre se bloquea por un
// falso negativo (A-21). Best-effort: sin red no rompe el flujo.
export async function ensureOriginBase(cwd = process.cwd(), baseBranch = null) {
  const git = simpleGit(cwd)
  if (!await git.checkIsRepo().catch(() => false)) {
    return { fetched: false, reason: 'no-repo' }
  }
  const remotes = await git.getRemotes(true).catch(() => [])
  const hasOrigin = remotes.some(r => r.name === 'origin')
  if (!hasOrigin) return { fetched: false, reason: 'no-origin' }
  const base = await resolveDetectionBase(cwd, baseBranch)
  try {
    await git.fetch('origin', base)
    return { fetched: true, base }
  } catch (err) {
    return { fetched: false, base, reason: 'fetch-failed', error: err.message }
  }
}

// Un commit menciona el ticket, pero solo prueba merge si además cambió al
// menos un path entregable. Un checkpoint de cierre que solo toca progress/
// no cuenta: la branch puede estar en el mismo SHA que la base.
export async function commitHasDeliverables(sha, cwd = process.cwd()) {
  const git = simpleGit(cwd)
  const raw = await git.raw(['show', '--name-only', '--format=', sha]).catch(() => '')
  return raw.split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .some(path => !isBookkeepingPath(path))
}

export function ticketMentionRegex(featureId) {
  return new RegExp(
    `(^|[^A-Za-z0-9])${String(featureId).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^A-Za-z0-9]|$)`
  )
}

export async function detectMergedInGit(featureId, cwd = process.cwd(), { baseBranch = null } = {}) {
  const git = simpleGit(cwd)
  if (!await git.checkIsRepo().catch(() => false)) {
    return { merged: false, source: 'norepo', reason: 'no-repo' }
  }

  const base = await resolveDetectionBase(cwd, baseBranch)
  const originRef = `origin/${base}`
  const originExists = await git.raw(['rev-parse', '--verify', originRef]).catch(() => null)
  const remotes = await git.getRemotes(true).catch(() => [])
  const hasOrigin = remotes.some(r => r.name === 'origin')

  // Con origin configurado, la verdad es el remoto. Si el ref no está
  // disponible localmente se falla cerrado: nunca se usa la base local para
  // declarar mergeado un trabajo que no está en origin (A-21).
  if (hasOrigin && !originExists) {
    return { merged: false, source: 'git', reason: 'no-origin-ref', base }
  }

  const refs = originExists ? [originRef] : [base]
  const tips = [`refs/heads/${featureId}`, `refs/remotes/origin/${featureId}`]
  let sawTip = false

  for (const ref of refs) {
    const exists = await git.raw(['rev-parse', '--verify', ref]).catch(() => null)
    if (!exists) continue

    // Evidencia estructural: el tip de la branch del ticket está contenido en
    // la base. Es la única prueba de merge cuando la branch todavía existe.
    for (const tip of tips) {
      const tipSha = await git.raw(['rev-parse', '--verify', tip]).catch(() => null)
      if (!tipSha) continue
      sawTip = true
      const baseSha = await git.raw(['rev-parse', '--verify', ref]).catch(() => null)
      // Una branch creada exactamente en el mismo SHA que la base no tiene
      // trabajo propio: no es evidencia de merge.
      if (baseSha && String(tipSha).trim() === String(baseSha).trim()) continue
      // `merge-base` es inequívoco: si devuelve el tip, el tip está contenido
      // en la base (merge real, no una mención).
      const mergeBase = await git.raw(['merge-base', tip, ref]).catch(() => null)
      const ancestor = Boolean(mergeBase && String(mergeBase).trim() === String(tipSha).trim())
      if (ancestor) {
        return { merged: true, source: 'git', ref, base, reason: 'branch-ancestor' }
      }
    }
  }

  // Si la branch existe y NO es ancestro de la base, no se declara mergeado
  // por una mención en un commit ajeno. El flujo normal sigue con branch/PR.
  if (sawTip) {
    return { merged: false, source: 'git', reason: 'branch-not-merged', base }
  }

  // Branch ya borrada: solo un commit cuyo subject empiece con el ID y que
  // toque progress/<ticket>/ puede considerarse evidencia de pertenencia.
  for (const ref of refs) {
    const exists = await git.raw(['rev-parse', '--verify', ref]).catch(() => null)
    if (!exists) continue
    const commits = await git.raw([
      'log', ref, '--format=%H', '--grep', featureId, '-n', '50',
    ]).catch(() => '')
    for (const sha of commits.split('\n').map(s => s.trim()).filter(Boolean)) {
      const subject = String(await git.raw(['show', '-s', '--format=%s', sha]).catch(() => '')).trim()
      if (!subject.startsWith(featureId)) continue
      const files = String(await git.raw(['show', '--name-only', '--format=', sha]).catch(() => ''))
        .split('\n').map(line => line.trim()).filter(Boolean)
      if (!files.some(path => path.startsWith(`progress/${featureId}/`))) continue
      return { merged: true, source: 'git', ref, base, reason: 'ticket-progress-commit' }
    }
  }
  return { merged: false, source: 'git', reason: 'no-deliverable-evidence', base }
}

// Reconstruye el estado de cierre desde remoto y git. No escribe: el llamador
// decide si persiste el parche (approve) o solo lo reporta (doctor/status).
export async function reconcileClosureState(featureId, merge = {}, cwd = process.cwd(), {
  findMergedPR = null,
  baseBranch = null,
} = {}) {
  let remote = null
  if (typeof findMergedPR === 'function') {
    remote = await findMergedPR(featureId).catch(() => null)
  }
  if (remote?.merged_at || remote?.merged) {
    return {
      merged: true,
      pr: remote.number ?? merge?.pr ?? null,
      source: 'github',
      reason: 'merged-pr',
      remote,
    }
  }
  const local = await detectMergedInGit(featureId, cwd, { baseBranch })
    .catch(err => ({ merged: false, source: 'git', reason: 'error', error: err.message }))
  if (local.merged) {
    return {
      merged: true,
      pr: merge?.pr ?? null,
      source: 'git',
      ref: local.ref,
      reason: local.reason,
      base: local.base,
    }
  }
  return {
    merged: false,
    pr: null,
    source: 'none',
    reason: local.reason ?? 'not-in-base',
    base: local.base ?? null,
  }
}

export { normalizeBranch }
