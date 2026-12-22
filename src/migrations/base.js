import fsExtra from 'fs-extra'
import { join, basename } from 'path'
import { createHash } from 'crypto'

const { ensureDir, pathExists, readFile, writeFile } = fsExtra

export function migrationStamp(now = new Date()) {
  return now.toISOString().replace(/[:.]/g, '-')
}

export async function readRawJson(cwd, relPath) {
  const file = join(cwd, relPath)
  if (!await pathExists(file)) return null
  try {
    return JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
  } catch {
    return null
  }
}

export async function writeRawJson(cwd, relPath, value) {
  const file = join(cwd, relPath)
  await ensureDir(join(file, '..'))
  await writeFile(file, JSON.stringify(value, null, 2) + '\n', 'utf8')
}

// Backup de un archivo antes de tocarlo. Devuelve la ruta del backup o null.
export async function backupFile(cwd, relPath) {
  const file = join(cwd, relPath)
  if (!await pathExists(file)) return null
  const dest = join(cwd, '.harness', 'backups', `${basename(relPath)}-${migrationStamp()}`)
  await ensureDir(join(cwd, '.harness', 'backups'))
  await writeFile(dest, await readFile(file, 'utf8'), 'utf8')
  return dest
}

export async function sha256File(cwd, relPath) {
  const file = join(cwd, relPath)
  if (!await pathExists(file)) return null
  return createHash('sha256').update(await readFile(file, 'utf8'), 'utf8').digest('hex')
}

export function hasContent(obj) {
  return Boolean(obj && typeof obj === 'object' && Object.keys(obj).length > 0)
}
