import simpleGit from 'simple-git'
import { createHash } from 'crypto'
import { LOCAL_STATE_PATHS } from './branches.js'

export const HARNESS_STASH_MARKER = 'harness-auto-stash'

async function listHarnessStashes(cwd) {
  const git = simpleGit(cwd)
  const raw = await git.raw(['stash', 'list', '--format=%gd%x09%gs']).catch(() => '')
  return raw.split('\n').map(line => line.trim()).filter(Boolean).map(line => {
    const [ref, subject] = line.split('\t')
    const index = Number((ref.match(/\{(\d+)\}/) ?? [])[1] ?? 0)
    return {
      ref,
      index,
      subject,
      harness: subject?.includes(HARNESS_STASH_MARKER) ?? false,
    }
  }).filter(entry => entry.harness)
}

async function hasUntrackedParent(cwd, ref) {
  const git = simpleGit(cwd)
  try {
    // `stash push -u` crea el tercer padre incluso sin untracked. Su árbol
    // contiene SOLO los untracked; si está vacío, no hay nada que proteger.
    const raw = await git.raw(['ls-tree', '-r', '--name-only', `${ref}^3`])
    return raw.trim().length > 0
  } catch {
    return false
  }
}

async function changedPaths(cwd, ref) {
  const git = simpleGit(cwd)
  const raw = await git.raw(['diff', '--name-only', `${ref}^1`, ref]).catch(() => null)
  if (raw === null) return null
  return raw.split('\n').map(line => line.trim()).filter(Boolean)
}

async function isRedundant(cwd, ref) {
  if (await hasUntrackedParent(cwd, ref)) {
    return { safe: false, reason: 'contiene archivos untracked; no se borra automáticamente' }
  }
  const paths = await changedPaths(cwd, ref)
  if (paths === null) return { safe: false, reason: 'no se pudo leer el stash' }
  if (paths.length === 0) return { safe: true, reason: 'stash vacío' }
  // A-14: un stash que solo contiene estado local no se restaura nunca (el
  // working tree es la verdad). Es seguro borrarlo; no hay trabajo de rama.
  if (paths.every(path => LOCAL_STATE_PATHS.includes(path))) {
    return { safe: true, reason: 'solo estado local (no se restaura desde stash)' }
  }
  const git = simpleGit(cwd)
  const diff = await git.raw(['diff', '--name-only', ref, 'HEAD', '--', ...paths]).catch(() => null)
  if (diff === null) return { safe: false, reason: 'no se pudo comparar con HEAD' }
  if (diff.trim()) return { safe: false, reason: 'su contenido no está en HEAD' }
  return { safe: true, reason: 'su contenido ya está en HEAD' }
}

async function stashKey(cwd, ref) {
  const git = simpleGit(cwd)
  const patch = await git.raw(['show', ref, '--pretty=format:', '-p']).catch(() => null)
  if (patch === null) return null
  const untracked = await git.raw(['rev-parse', `${ref}^3`]).catch(() => '')
  return createHash('sha256').update(`${patch}\n---untracked---\n${untracked}`).digest('hex')
}

// Borra solo stashes del CLI que sean demostrablemente redundantes:
// - su contenido ya está en HEAD, o
// - son duplicados exactos de otro stash más reciente.
// Nunca aplica, reemplaza ni borra archivos del working tree. Si el árbol está
// sucio o hay untracked, se omite: la seguridad manda sobre la limpieza.
export async function pruneHarnessStashes(cwd = process.cwd(), {
  dryRun = false,
  requireClean = true,
} = {}) {
  const git = simpleGit(cwd)
  if (!await git.checkIsRepo().catch(() => false)) {
    return { skipped: true, reason: 'no es un repo git', dropped: [], kept: [] }
  }
  if (requireClean) {
    const status = await git.status().catch(() => null)
    if (!status || (status.files ?? []).length > 0) {
      return { skipped: true, reason: 'working tree sucio; no se toca', dropped: [], kept: [] }
    }
  }

  const stashes = await listHarnessStashes(cwd)
  if (stashes.length === 0) return { skipped: false, dropped: [], kept: [] }

  const keys = new Map()
  for (const stash of stashes) {
    keys.set(stash.ref, await stashKey(cwd, stash.ref))
  }
  // Para duplicados se conserva el más reciente (índice más bajo).
  const newestByKey = new Map()
  for (const stash of [...stashes].sort((a, b) => a.index - b.index)) {
    const key = keys.get(stash.ref)
    if (key && !newestByKey.has(key)) newestByKey.set(key, stash.ref)
  }

  const dropped = []
  const kept = []
  // Procesar del más viejo al más nuevo: al borrar un índice alto, los índices
  // menores no se desplazan.
  for (const stash of [...stashes].sort((a, b) => b.index - a.index)) {
    const key = keys.get(stash.ref)
    const duplicate = key && newestByKey.get(key) && newestByKey.get(key) !== stash.ref
    const redundant = duplicate
      ? { safe: true, reason: `duplicado exacto de ${newestByKey.get(key)}` }
      : await isRedundant(cwd, stash.ref)

    if (!redundant.safe) {
      kept.push({ ref: stash.ref, reason: redundant.reason })
      continue
    }
    if (dryRun) {
      dropped.push({ ref: stash.ref, reason: redundant.reason, dryRun: true })
      continue
    }
    try {
      await git.raw(['stash', 'drop', stash.ref])
      dropped.push({ ref: stash.ref, reason: redundant.reason })
    } catch (err) {
      kept.push({ ref: stash.ref, reason: `no se pudo borrar: ${err.message}` })
    }
  }
  return { skipped: false, dropped, kept }
}

export function formatPruneResult(result) {
  if (result.skipped) return [`omitido: ${result.reason}`]
  const lines = []
  for (const item of result.dropped) {
    lines.push(`${item.dryRun ? 'se borraría' : 'borrado'} ${item.ref}: ${item.reason}`)
  }
  for (const item of result.kept) {
    lines.push(`conservado ${item.ref}: ${item.reason}`)
  }
  if (lines.length === 0) lines.push('sin stashes harness-auto-stash')
  return lines
}
