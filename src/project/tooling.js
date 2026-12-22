import fsExtra from 'fs-extra'
import { join, dirname } from 'path'
import { createHash } from 'crypto'
import { readdir, stat } from 'fs/promises'

const { pathExists, readFile, writeFile, ensureDir, rename, remove } = fsExtra

// ─── Tooling generado por el CLI ─────────────────────────────────────────────
// Una sola lista para todo el runtime. El manifest `.harness/tooling.json`
// registra exactamente lo que el CLI generó; cualquier flujo que clasifique
// paths (stash, commit scope, impact map, doctor) usa esta lista y no copias
// hardcodeadas que se desincronizan.

export const TOOLING_GENERATED_DIRS = [
  '.harness/agents/prompts',
  '.harness/runtime',
  '.claude/agents',
  '.claude/commands',
  '.claude/hooks',
  '.opencode/agents',
  '.opencode/commands',
  '.opencode/plugins/harness-watchdog',
  '.opencode/plugins/harness-questions',
]

export const TOOLING_GENERATED_FILES = [
  'AGENTS.md',
  'CLAUDE.md',
  'opencode.json',
  '.claude/settings.json',
  '.harness/tooling.json',
]

export const TOOLING_GENERATED_PATHS = [
  ...TOOLING_GENERATED_DIRS,
  ...TOOLING_GENERATED_FILES,
]

export const TOOLING_MANIFEST_FILE = '.harness/tooling.json'
export const TOOLING_MANIFEST_VERSION = 1

export function toolingManifestPath(cwd = process.cwd()) {
  return join(cwd, TOOLING_MANIFEST_FILE)
}

export function normalizeToolingPath(path) {
  return String(path ?? '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
}

// `manifestPaths` puede venir del manifest en disco. Si no existe, se usa la
// lista canónica. Un path del manifest se considera generado igual que uno
// canónico: el manifest solo puede ampliar, nunca reducir, la protección.
export function isToolingPath(path, manifestPaths = null) {
  const norm = normalizeToolingPath(path)
  if (!norm) return false
  const all = new Set([
    ...TOOLING_GENERATED_PATHS.map(normalizeToolingPath),
    ...(manifestPaths ?? []).map(normalizeToolingPath),
  ])
  for (const base of all) {
    if (!base) continue
    if (norm === base) return true
    if (norm.startsWith(`${base}/`)) return true
    // Un directorio padre (`.claude/`) contiene tooling generado.
    if (base.startsWith(`${norm}/`)) return true
  }
  return false
}

export async function readToolingManifest(cwd = process.cwd()) {
  const file = toolingManifestPath(cwd)
  if (!await pathExists(file)) return null
  try {
    const raw = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
    const paths = Array.isArray(raw?.paths) ? raw.paths.filter(p => typeof p === 'string') : []
    const hashes = raw?.hashes && typeof raw.hashes === 'object' && !Array.isArray(raw.hashes)
      ? Object.fromEntries(Object.entries(raw.hashes).filter(([, v]) => typeof v === 'string'))
      : {}
    return {
      version: Number.isInteger(raw?.version) ? raw.version : TOOLING_MANIFEST_VERSION,
      generated_at: raw?.generated_at ?? null,
      paths,
      hashes,
    }
  } catch {
    return null
  }
}

export function contentHash(content) {
  return createHash('sha256').update(String(content ?? ''), 'utf8').digest('hex')
}

async function fileHashes(cwd, relPath) {
  const abs = join(cwd, relPath)
  let info
  try {
    info = await stat(abs)
  } catch {
    return {}
  }
  if (info.isFile()) {
    try {
      return { [normalizeToolingPath(relPath)]: contentHash(await readFile(abs, 'utf8')) }
    } catch {
      return {}
    }
  }
  if (!info.isDirectory()) return {}
  const out = {}
  const walk = async (dir, prefix) => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      const rel = `${prefix}/${entry.name}`
      const full = join(dir, entry.name)
      if (entry.isDirectory()) await walk(full, rel)
      else if (entry.isFile()) {
        try {
          out[normalizeToolingPath(rel)] = contentHash(await readFile(full, 'utf8'))
        } catch { /* archivo ilegible: no se registra */ }
      }
    }
  }
  await walk(abs, normalizeToolingPath(relPath))
  return out
}

export async function collectToolingHashes(cwd = process.cwd(), paths = TOOLING_GENERATED_PATHS) {
  const out = {}
  for (const rel of [...new Set((paths ?? []).map(normalizeToolingPath).filter(Boolean))]) {
    Object.assign(out, await fileHashes(cwd, rel))
  }
  return out
}

async function atomicWrite(file, content) {
  await ensureDir(dirname(file))
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  await writeFile(tmp, content, 'utf8')
  try {
    await rename(tmp, file)
  } catch {
    await remove(file).catch(() => {})
    await rename(tmp, file)
  }
}

export async function writeToolingManifest(cwd = process.cwd(), paths = TOOLING_GENERATED_PATHS, {
  preserveHashes = {},
  excludeHashes = [],
  // `false` = no afirmar que los archivos existentes los escribió el CLI.
  // Se usa en migraciones (`setup`, manifest ausente): sin evidencia, no se
  // registra huella y un prompt personalizado queda protegido.
  recordHashes = true,
} = {}) {
  const file = toolingManifestPath(cwd)
  const normalizedPaths = [...new Set((paths ?? []).map(normalizeToolingPath).filter(Boolean))].sort()
  // Los hashes distinguen "el CLI escribió esto" de "alguien lo personalizó".
  // `preserveHashes` mantiene la última huella generada para archivos que el
  // CLI decidió no sobrescribir; `excludeHashes` evita registrar como
  // generado un archivo personalizado sin huella previa.
  let hashes = {}
  if (recordHashes) {
    hashes = { ...(await collectToolingHashes(cwd, normalizedPaths)) }
    // El manifest no puede hashearse a sí mismo: se escribe después.
    delete hashes[TOOLING_MANIFEST_FILE]
  } else {
    // Conservar la procedencia ya conocida; no inventar la de archivos
    // preexistentes.
    hashes = { ...((await readToolingManifest(cwd))?.hashes ?? {}) }
  }
  for (const rel of excludeHashes ?? []) {
    delete hashes[normalizeToolingPath(rel)]
  }
  for (const [rel, hash] of Object.entries(preserveHashes ?? {})) {
    if (hash) hashes[normalizeToolingPath(rel)] = hash
  }
  const data = {
    version: TOOLING_MANIFEST_VERSION,
    generated_at: new Date().toISOString(),
    paths: normalizedPaths,
    hashes,
  }
  await atomicWrite(file, JSON.stringify(data, null, 2) + '\n')
  return data
}

export async function ensureToolingManifest(cwd = process.cwd()) {
  const current = await readToolingManifest(cwd)
  if (current) return { created: false, manifest: current }
  return {
    created: true,
    manifest: await writeToolingManifest(cwd, TOOLING_GENERATED_PATHS, { recordHashes: false }),
  }
}
