import fsExtra from 'fs-extra'
import { join } from 'path'

const { pathExists, readFile, writeFile } = fsExtra

const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

// ─── `.env` del proyecto (solo para refs ${env:VAR} de MCP) ──────────────────
// Harness no carga `.env` en process.env: lo lee best-effort para resolver
// variables referenciadas por servidores MCP, sin pisar variables ya
// exportadas en el entorno del proceso. También permite que el wizard escriba
// una variable en `.env` en vez de duplicar el secreto en mcp.config.json.

export function parseEnvContent(text) {
  const out = {}
  for (const rawLine of String(text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line)
    if (!match) continue
    const key = match[1]
    let value = match[2].trim()
    if (value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
       (value.startsWith("'") && value.endsWith("'")))) {
      const quote = value[0]
      value = value.slice(1, -1)
      if (quote === '"') {
        value = value
          .replace(/\\n/g, '\n')
          .replace(/\\r/g, '\r')
          .replace(/\\t/g, '\t')
          .replace(/\\"/g, '"')
          .replace(/\\\\/g, '\\')
      }
    } else {
      const comment = value.indexOf(' #')
      if (comment >= 0) value = value.slice(0, comment).trim()
    }
    out[key] = value
  }
  return out
}

export async function readProjectEnv(cwd = process.cwd()) {
  const merged = {}
  for (const file of ['.env', '.env.local']) {
    const filePath = join(cwd, file)
    if (!await pathExists(filePath)) continue
    const raw = await readFile(filePath, 'utf8').catch(() => '')
    Object.assign(merged, parseEnvContent(raw))
  }
  return merged
}

export async function loadProjectEnv(cwd = process.cwd(), baseEnv = process.env) {
  const fromFile = await readProjectEnv(cwd).catch(() => ({}))
  const out = { ...fromFile }
  for (const [key, value] of Object.entries(baseEnv ?? {})) {
    if (value !== undefined) out[key] = value
  }
  return out
}

export function formatEnvValue(value) {
  const str = String(value ?? '')
  if (/[\r\n]/.test(str)) throw new Error('valor de .env no puede contener saltos de línea')
  if (!/[\s#"'\\]/.test(str)) return str
  return `"${str.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

async function ensureEnvInGitignore(cwd) {
  const gitignorePath = join(cwd, '.gitignore')
  const content = await pathExists(gitignorePath) ? await readFile(gitignorePath, 'utf8') : ''
  if (content.split(/\r?\n/).some(line => line.trim() === '.env')) return
  const next = content
    ? `${content}${content.endsWith('\n') ? '' : '\n'}.env\n`
    : '.env\n'
  await writeFile(gitignorePath, next, 'utf8')
}

export async function upsertEnvFile(cwd, updates = {}) {
  const entries = Object.entries(updates ?? {}).filter(([key]) => KEY_RE.test(key))
  if (entries.length === 0) return { changed: false, keys: [] }
  const envPath = join(cwd, '.env')
  const existing = await pathExists(envPath) ? await readFile(envPath, 'utf8') : ''
  const eol = existing.includes('\r\n') ? '\r\n' : '\n'
  const lines = existing ? existing.replace(/^\uFEFF/, '').split(/\r?\n/) : []
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  const remaining = new Map(entries)
  for (let i = 0; i < lines.length; i++) {
    const match = /^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)(\s*=).*$/.exec(lines[i])
    if (!match) continue
    const key = match[2]
    if (!remaining.has(key)) continue
    lines[i] = `${match[1]}${key}${match[3]}${formatEnvValue(remaining.get(key))}`
    remaining.delete(key)
  }
  for (const [key, value] of remaining.entries()) {
    lines.push(`${key}=${formatEnvValue(value)}`)
  }
  let next = lines.join(eol)
  if (next) next += eol
  const changed = next !== existing
  if (changed) await writeFile(envPath, next, 'utf8')
  await ensureEnvInGitignore(cwd)
  return { changed, keys: entries.map(([key]) => key) }
}
