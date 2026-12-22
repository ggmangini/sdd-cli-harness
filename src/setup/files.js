import fsExtra from 'fs-extra'
import { join, dirname } from 'path'
import simpleGit from 'simple-git'
import { SETUP_DIR } from './observations.js'

const { pathExists, readFile, writeFile, ensureDir, copy } = fsExtra

export async function readJsonIfExists(cwd, rel) {
  const file = join(cwd, rel)
  if (!await pathExists(file)) return null
  try {
    return JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
  } catch (err) {
    throw new Error(`${rel} no es JSON válido: ${err.message}`)
  }
}

export async function writeJson(cwd, rel, data) {
  const file = join(cwd, rel)
  await ensureDir(dirname(file))
  await writeFile(file, JSON.stringify(data, null, 2) + '\n', 'utf8')
}

export async function backupFile(cwd, rel, stamp) {
  const src = join(cwd, rel)
  if (!await pathExists(src)) return null
  const dest = join(cwd, SETUP_DIR, `backup-${stamp}`, rel)
  await ensureDir(dirname(dest))
  await copy(src, dest, { overwrite: true })
  return dest
}

export async function backupFiles(cwd, rels, stamp) {
  const backups = []
  for (const rel of rels) {
    const dest = await backupFile(cwd, rel, stamp)
    if (dest) backups.push({ rel, dest })
  }
  return backups
}

export async function restoreBackups(cwd, backups) {
  for (const { rel, dest } of backups ?? []) {
    try {
      await copy(dest, join(cwd, rel), { overwrite: true })
    } catch { /* best-effort: el backup sigue en .harness/setup */ }
  }
}

export async function isTracked(cwd, rel) {
  const git = simpleGit(cwd)
  if (!await git.checkIsRepo().catch(() => false)) return false
  const out = await git.raw(['ls-files', '--error-unmatch', '--', rel]).catch(() => null)
  return Boolean(out && String(out).trim())
}

export function backupStamp() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}
