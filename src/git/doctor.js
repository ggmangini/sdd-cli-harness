import fsExtra from 'fs-extra'
const { readFile, writeFile, pathExists } = fsExtra
import { join, relative, resolve } from 'path'
import simpleGit from 'simple-git'
import { isAutoMergeableState } from './branches.js'

// ─── doctor: diagnóstico y reparación de estado corrupto ─────────────────────
// Escanea archivos de estado del proyecto buscando JSON ilegible y
// marcadores de conflicto. Sin --fix solo diagnostica. Con --fix reconstruye
// lo que tiene regla determinista (feature_list/history/checkpoints/current
// fusionando el stash harness-auto-stash contra HEAD) con backup previo.
// Lo demás se reporta para mano. Puro salvo disco: scanProject(cwd).

const MARKER_RE = /^(<{7}|={7}|>{7})/m

const STATE_FILES = [
  'feature_list.json',
  'progress/history.md',
  'CHECKPOINTS.md',
  'progress/current.md',
]

export async function listProgressJsons(cwd) {
  const { readdir } = await import('fs/promises')
  const dir = join(cwd, 'progress')
  try {
    return (await readdir(dir))
      .filter(f => f.endsWith('.json'))
      .map(f => join('progress', f).replace(/\\/g, '/'))
  } catch {
    return []
  }
}

export async function scanProject(cwd = process.cwd()) {
  const findings = []
  // Archivos globales + todo progress/<T>/ (recursivo).
  const files = [...STATE_FILES]
  const { readdir } = await import('fs/promises')
  try {
    const entries = await readdir(join(cwd, 'progress'), { withFileTypes: true })
    for (const e of entries) {
      if (!e.isDirectory()) {
        if (e.name.endsWith('.json') || e.name.endsWith('.md')) {
          const rel = join('progress', e.name).replace(/\\/g, '/')
          if (!files.includes(rel)) files.push(rel)
        }
        continue
      }
      const base = join(cwd, 'progress', e.name)
      const walk = async (dir, rel) => {
        let items = []
        try {
          items = await readdir(dir, { withFileTypes: true })
        } catch { return }
        for (const it of items) {
          if (it.isDirectory()) await walk(join(dir, it.name), `${rel}/${it.name}`)
          else if (it.name.endsWith('.json') || it.name.endsWith('.md')) files.push(`${rel}/${it.name}`)
        }
      }
      await walk(base, `progress/${e.name}`)
    }
  } catch { /* sin progress */ }
  for (const f of files) {
    const abs = join(cwd, f)
    if (!await pathExists(abs)) continue
    const text = (await readFile(abs, 'utf8')).replace(/^\uFEFF/, '')
    const markers = MARKER_RE.test(text)
    let jsonError = null
    if (f.endsWith('.json')) {
      try {
        JSON.parse(text)
      } catch (err) {
        jsonError = err.message
      }
    }
    if (markers || jsonError) {
      findings.push({
        file: f,
        markers,
        jsonError,
        repairable: f === 'feature_list.json' || f === 'progress/history.md' ||
          f === 'CHECKPOINTS.md' || f === 'progress/current.md',
      })
    }
  }
  return findings
}

// Busca entradas de stash creadas por el CLI (harness-auto-stash). Retorna
// [{ ref: 'stash@{n}', message }] sin tocar nada.
export async function findHarnessStashes(cwd = process.cwd()) {
  const git = simpleGit(cwd)
  if (!await git.checkIsRepo().catch(() => false)) return []
  const list = await git.raw(['stash', 'list']).catch(() => '')
  const out = []
  list.split('\n').forEach((line) => {
    const m = line.match(/^(stash@\{\d+\}):.*(harness-auto-stash:[^\n]*)/)
    if (m) out.push({ ref: m[1], message: m[2].trim() })
  })
  return out
}

// ─── Estado real de Git ─────────────────────────────────────────────────────
// Un `doctor` que dice "sano" con archivos en conflicto (UU) o un merge/rebase
// a medias es un falso verde. Este scan es la fuente para el diagnóstico.
export async function scanGitState(cwd = process.cwd()) {
  const git = simpleGit(cwd)
  if (!await git.checkIsRepo().catch(() => false)) {
    return {
      isRepo: false,
      unmerged: [],
      mergeInProgress: false,
      rebaseInProgress: false,
      cherryPickInProgress: false,
      revertInProgress: false,
      branch: null,
      stashes: [],
    }
  }
  const raw = await git.raw(['diff', '--name-only', '--diff-filter=U']).catch(() => '')
  const unmerged = raw.split('\n').map(s => s.trim()).filter(Boolean)
  // `git rev-parse --git-path` resuelve worktrees (donde `.git` es un archivo).
  const exists = async (rel) => {
    const p = await git.raw(['rev-parse', '--git-path', rel]).catch(() => null)
    if (!p) return false
    return pathExists(resolve(cwd, p.trim()))
  }
  const mergeInProgress = Boolean(await git.raw(['rev-parse', '-q', '--verify', 'MERGE_HEAD']).catch(() => null))
  const rebaseInProgress = await exists('rebase-merge') || await exists('rebase-apply')
  const cherryPickInProgress = await exists('CHERRY_PICK_HEAD')
  const revertInProgress = await exists('REVERT_HEAD')
  const branch = await git.revparse(['--abbrev-ref', 'HEAD']).catch(() => null)
  const stashes = await findHarnessStashes(cwd).catch(() => [])
  return {
    isRepo: true,
    unmerged,
    mergeInProgress,
    rebaseInProgress,
    cherryPickInProgress,
    revertInProgress,
    branch: branch?.trim() || null,
    stashes,
  }
}

export function gitStateProblems(state) {
  if (!state?.isRepo) return []
  const problems = []
  if (state.unmerged?.length > 0) {
    problems.push({
      key: 'unmerged',
      detail: `${state.unmerged.length} archivo(s) sin resolver: ${state.unmerged.join(', ')}`,
      repairable: state.unmerged.every(f => isAutoMergeableState(f)),
    })
  }
  if (state.mergeInProgress) problems.push({ key: 'merge', detail: 'merge en curso (MERGE_HEAD)', repairable: false })
  if (state.rebaseInProgress) problems.push({ key: 'rebase', detail: 'rebase en curso', repairable: false })
  if (state.cherryPickInProgress) problems.push({ key: 'cherry-pick', detail: 'cherry-pick en curso', repairable: false })
  if (state.revertInProgress) problems.push({ key: 'revert', detail: 'revert en curso', repairable: false })
  return problems
}

// Repara SOLO estado/tooling: fusiona archivos de estado auto-mergeables.
// Nunca resuelve código ni aborta merge/rebase: eso es decisión humana.
export async function repairGitState(cwd = process.cwd(), state = null) {
  const gitState = state ?? await scanGitState(cwd)
  if (!gitState.isRepo || gitState.unmerged.length === 0) {
    return { resolved: [], manual: gitState.unmerged ?? [], actions: [] }
  }
  const { autoResolveStashPopConflicts } = await import('./branches.js')
  const result = await autoResolveStashPopConflicts(cwd)
  return {
    resolved: result.resolved ?? [],
    manual: result.manual ?? [],
    actions: (result.resolved ?? []).map(f => `estado fusionado: ${f}`),
  }
}

// Repara un archivo fusionando lado stash (trabajo vivo) contra HEAD
// (resultado del merge). Retorna { repaired: bool, detail }.
export async function repairFromStash(cwd, file, stashRef, ticketId) {
  const git = simpleGit(cwd)
  const norm = file.replace(/\\/g, '/')
  const show = async (rev) => git.raw(['show', `${rev}:${file}`]).catch(() => null)
  const stashText = await show(stashRef)
  const headText = await show('HEAD')
  if (stashText === null || headText === null) {
    return { repaired: false, detail: `${file}: sin ambos lados (stash/HEAD) — a mano` }
  }
  const { mergeFeatureLists, mergeHistories, mergeCheckpoints } =
    await import('./recover.js')
  try {
    let merged = null
    if (norm === 'feature_list.json') {
      if (!ticketId) return { repaired: false, detail: `${file}: sin ticket activo para fusionar — a mano` }
      merged = JSON.stringify(
        mergeFeatureLists(JSON.parse(stashText), JSON.parse(headText), ticketId), null, 2) + '\n'
    } else if (norm === 'progress/history.md') {
      merged = mergeHistories(stashText, headText)
    } else if (norm === 'CHECKPOINTS.md') {
      merged = mergeCheckpoints(stashText, headText)
    } else if (norm === 'progress/current.md') {
      merged = stashText // puntero a la tarea activa: manda el trabajo vivo
    } else {
      return { repaired: false, detail: `${file}: sin regla de fusión — a mano` }
    }
    const abs = join(cwd, norm)
    const prev = await readFile(abs, 'utf8').catch(() => '')
    const bak = `${abs}.corrupt-${Date.now()}.bak`
    await writeFile(bak, prev, 'utf8').catch(() => {})
    await writeFile(abs, merged, 'utf8')
    // Validar que quedó parseable si es JSON.
    if (norm.endsWith('.json')) JSON.parse(merged)
    await git.add(file).catch(() => {})
    return { repaired: true, detail: `${file} reconstruido (backup: ${relative(cwd, bak)})` }
  } catch (err) {
    return { repaired: false, detail: `${file}: fusión falló (${err.message}) — a mano` }
  }
}
