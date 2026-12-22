import simpleGit from 'simple-git'
import { resolveBaseBranch } from '../git/branches.js'

// Evaluación pura de los hechos de merge (M24.2). `mode` = pr | local | offline.
// - pr: exige PR MERGED + merge commit ancestro de la base.
// - local: merge commit/ancestro en la base.
// - offline: solo prueba local de ancestro; se marca degraded.
export function evaluateMergeFacts({
  mode = 'local',
  mergeCommit = null,
  baseSha = null,
  isAncestor = null,
  pr = null,
} = {}) {
  if (mode === 'pr') {
    if (!pr) return { merged: false, degraded: false, reason: 'sin PR' }
    if (pr.state === 'MERGED' && isAncestor === true) return { merged: true, degraded: false, reason: null }
    if (pr.state === 'CLOSED' && pr.merged !== true) return { merged: false, degraded: false, reason: 'PR cerrado sin merge' }
    if (isAncestor === null || isAncestor === undefined) {
      return { merged: false, degraded: true, reason: 'API no disponible y sin prueba local de ancestro' }
    }
    if (isAncestor !== true) return { merged: false, degraded: false, reason: 'merge commit no es ancestro de la base' }
    return { merged: false, degraded: false, reason: `PR en estado ${pr.state ?? 'desconocido'}` }
  }
  if (mode === 'local') {
    if (isAncestor === true) return { merged: true, degraded: false, reason: null }
    return { merged: false, degraded: false, reason: 'no hay merge/ancestro en la base' }
  }
  // offline
  if (isAncestor === true) return { merged: true, degraded: true, reason: 'offline: solo prueba local de ancestro' }
  return { merged: false, degraded: true, reason: 'offline: no se pudo probar ancestro' }
}

// Verificación con E/S (git). `deps` permite inyectar PR/isAncestor en tests y
// evitar red. No confía en `merge.merged=true` del estado (M24.2).
export async function verifyMergeFacts({
  cwd = process.cwd(),
  ticket = null,
  mode = 'local',
  deps = {},
} = {}) {
  const git = simpleGit(cwd)
  const isRepo = await git.checkIsRepo().catch(() => false)

  let baseSha = deps.baseSha ?? null
  if (!baseSha && isRepo) {
    const branch = await resolveBaseBranch(await git.branchLocal()).catch(() => 'main')
    baseSha = await git.revparse([branch]).catch(() => null)
  }

  const mergeCommit = deps.mergeCommit ?? null
  let isAncestor = deps.isAncestor
  if (isAncestor === undefined) {
    if (isRepo && baseSha && mergeCommit) {
      isAncestor = await git.raw(['merge-base', '--is-ancestor', mergeCommit, baseSha])
        .then(() => true)
        .catch(() => false)
    } else {
      isAncestor = null
    }
  }

  const evaluated = evaluateMergeFacts({
    mode,
    mergeCommit,
    baseSha,
    isAncestor,
    pr: deps.pr ?? null,
  })

  return {
    ...evaluated,
    mode,
    ticket,
    merge_commit: mergeCommit,
    base_sha: baseSha,
  }
}

// Construye `facts` para persistir en `merge.json` a partir de la verificación
// y de datos de tag/Jira (M24.3). Puro.
export function buildClosureFacts({ merge = null, tagSha = null, jiraStatus = null, pr = null } = {}) {
  return {
    merge_commit: merge?.merge_commit ?? null,
    base_sha: merge?.base_sha ?? null,
    pr: pr ?? merge?.pr ?? null,
    tag_sha: tagSha ?? null,
    jira_status: jiraStatus ?? null,
    degraded: merge?.degraded === true,
  }
}
