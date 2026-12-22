import simpleGit from 'simple-git'
import { resolveBaseBranch } from './branches.js'

// ─── Cambios reales del ticket ──────────────────────────────────────────────
// `files_modified` no puede validarse solo con `existsSync`: un ticket puede
// borrar o renombrar archivos. Esta función devuelve el conjunto de paths
// tocados (committed + working tree) con sus estados D/R.

export function parseNameStatus(raw) {
  const paths = new Set()
  const deleted = new Set()
  const renamed = new Set()
  const statuses = new Map()
  for (const line of String(raw ?? '').split('\n')) {
    const text = line.trim()
    if (!text) continue
    const parts = text.split('\t')
    const code = parts[0] ?? ''
    if (code.startsWith('R') || code.startsWith('C')) {
      const oldPath = parts[1]
      const newPath = parts[2]
      if (oldPath) { paths.add(oldPath); renamed.add(oldPath); statuses.set(oldPath, code) }
      if (newPath) { paths.add(newPath); renamed.add(newPath); statuses.set(newPath, code) }
      continue
    }
    const file = parts[1]
    if (!file) continue
    paths.add(file)
    statuses.set(file, code)
    if (code.startsWith('D')) deleted.add(file)
  }
  return { paths, deleted, renamed, statuses }
}

export function parsePorcelainZ(raw) {
  const paths = new Set()
  const deleted = new Set()
  const renamed = new Set()
  const statuses = new Map()
  const tokens = String(raw ?? '').split('\0')
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i]
    if (!entry || entry.length < 4) continue
    const code = entry.slice(0, 2)
    const file = entry.slice(3)
    if (!file) continue
    paths.add(file)
    statuses.set(file, code)
    if (code.includes('D')) deleted.add(file)
    if (code.includes('R') || code.includes('C')) {
      const newPath = tokens[++i]
      if (newPath) {
        paths.add(newPath)
        renamed.add(file)
        renamed.add(newPath)
        statuses.set(newPath, code)
      }
    }
  }
  return { paths, deleted, renamed, statuses }
}

function mergeSets(target, source) {
  for (const value of source ?? []) target.add(value)
}

export async function changedPathsForTicket(cwd = process.cwd(), baseBranch = null) {
  const empty = {
    isRepo: false,
    paths: new Set(),
    committed: new Set(),
    working: new Set(),
    deleted: new Set(),
    renamed: new Set(),
    statuses: new Map(),
  }
  const git = simpleGit(cwd)
  if (!await git.checkIsRepo().catch(() => false)) return empty

  let base = baseBranch
  if (!base) {
    try { base = resolveBaseBranch(await git.branchLocal()) } catch { base = 'main' }
  }
  const diffRaw = await git.raw(['diff', '--name-status', '-M', `${base}...HEAD`]).catch(() => '')
  const statusRaw = await git.raw(['status', '--porcelain=v1', '-z']).catch(() => '')
  const diff = parseNameStatus(diffRaw)
  const status = parsePorcelainZ(statusRaw)

  const paths = new Set()
  const committed = new Set(diff.paths)
  const working = new Set(status.paths)
  const deleted = new Set()
  const renamed = new Set()
  const statuses = new Map()
  mergeSets(paths, diff.paths)
  mergeSets(paths, status.paths)
  mergeSets(deleted, diff.deleted)
  mergeSets(deleted, status.deleted)
  mergeSets(renamed, diff.renamed)
  mergeSets(renamed, status.renamed)
  for (const [path, code] of diff.statuses) statuses.set(path, code)
  for (const [path, code] of status.statuses) statuses.set(path, code)

  return { isRepo: true, base, paths, committed, working, deleted, renamed, statuses }
}
