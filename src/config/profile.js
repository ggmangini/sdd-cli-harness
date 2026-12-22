import fsExtra from 'fs-extra'
import { join } from 'path'
import { rename } from 'fs/promises'
import { isTicketOverridable } from './profileFields.js'

const { ensureDir, pathExists, readFile, writeFile, stat, remove } = fsExtra

export const PROFILE_FILE = '.harness/project-profile.json'
const PROFILE_LOCK_FILE = '.harness/profile.lock'
const PROFILE_LOCK_STALE_MS = 10 * 60 * 1000

// ─── Path helpers ────────────────────────────────────────────────────────────

export function profilePath(cwd = process.cwd()) {
  return join(cwd, PROFILE_FILE)
}

export function getPath(obj, path) {
  if (obj == null) return undefined
  let cur = obj
  for (const part of String(path).split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined
    cur = cur[part]
  }
  return cur
}

export function profileStamp(now = new Date()) {
  return now.toISOString().replace(/[:.]/g, '-')
}

// ─── Perfil vacío (18.2) ─────────────────────────────────────────────────────

export function emptyProfile({ config_sha256 = null, shared_sha256 = null, local_sha256 = null } = {}) {
  return {
    schema_version: 1,
    generated_at: new Date().toISOString(),
    config_sha256,
    shared_sha256,
    local_sha256,
    entries: {},
  }
}

// ─── Expiración (18.4) ───────────────────────────────────────────────────────

export function entryExpired(entry, now = Date.now()) {
  if (!entry) return false
  if (entry.mode === 'override' || entry.mode === 'fallback') return false
  if (!entry.expires_at) return false // null = revalidar en setup/doctor, no expirado en runtime
  return Date.parse(entry.expires_at) <= now
}

// ─── Resolución por precedencia (18.3) ───────────────────────────────────────
// Pura y testeable: no lee disco ni process.env.
//
// Precedencia:
//   1. override del test/ticket (solo campos ticketOverridable)
//   2. valor explícito en config efectiva (no null)
//   3. valor del perfil vigente (measured/detected/auto, no expirado)
//   4. fallback del CLI (solo si está documentado)
//
// `config` es la config EFECTIVA (shared + local ya resuelta por
// loadEffectiveConfig); la precedencia local/shared vive ahí.
export function resolveProfileField(field, { test = null, ticket = null, config = null, profile = null, fallback = undefined, now = Date.now() } = {}) {
  const base = {
    value: null,
    resolved: false,
    mode: null,
    source: null,
    confidence: null,
    stale: false,
    conflict: null,
    reason: null,
  }

  // 1. override del test/ticket (solo campos allowlisted).
  if (isTicketOverridable(field)) {
    const testValue = getPath(test, field)
    if (testValue !== undefined) {
      return { ...base, value: testValue, resolved: true, mode: 'override', source: 'test', confidence: 'high' }
    }
    const ticketValue = getPath(ticket, field)
    if (ticketValue !== undefined) {
      return { ...base, value: ticketValue, resolved: true, mode: 'override', source: 'ticket', confidence: 'high' }
    }
  }

  // 2. valor explícito en config efectiva (no null: null = usar capa inferior).
  const configValue = getPath(config, field)
  if (configValue !== undefined && configValue !== null) {
    return { ...base, value: configValue, resolved: true, mode: 'override', source: 'harness.config.json', confidence: 'high' }
  }

  // 3. valor del perfil vigente.
  const entry = profile?.entries?.[field] ?? null
  if (entry) {
    if (entry.mode === 'ambiguous') {
      return { ...base, mode: 'ambiguous', source: entry.source, confidence: entry.confidence, reason: 'ambiguous: requiere decisión humana' }
    }
    if (entry.conflict) {
      return { ...base, mode: entry.mode ?? 'detected', source: entry.source, confidence: entry.confidence, conflict: entry.conflict, reason: 'conflicto config vs perfil' }
    }
    if (entryExpired(entry, now)) {
      return { ...base, mode: entry.mode, source: entry.source, confidence: entry.confidence, stale: true, reason: 'expirado' }
    }
    return {
      ...base,
      value: entry.value,
      resolved: true,
      mode: entry.mode,
      source: entry.source,
      confidence: entry.confidence,
    }
  }

  // 4. fallback del CLI (solo si está documentado).
  if (fallback !== undefined) {
    return { ...base, value: fallback, resolved: true, mode: 'fallback', source: null, confidence: 'low' }
  }

  return { ...base, reason: 'sin valor y sin fallback documentado' }
}

// ─── Lectura/escritura atómica (18.5) ────────────────────────────────────────

export async function readProfile(cwd = process.cwd()) {
  const file = profilePath(cwd)
  if (!await pathExists(file)) return null
  try {
    const raw = await readFile(file, 'utf8')
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return {
      schema_version: Number.isInteger(parsed.schema_version) ? parsed.schema_version : 1,
      generated_at: parsed.generated_at ?? null,
      config_sha256: parsed.config_sha256 ?? null,
      shared_sha256: parsed.shared_sha256 ?? null,
      local_sha256: parsed.local_sha256 ?? null,
      entries: parsed.entries && typeof parsed.entries === 'object' ? parsed.entries : {},
    }
  } catch {
    return null
  }
}

// Salud del perfil para `doctor`: presencia, cantidad de entradas, campos
// ambiguous y entradas expiradas. No escribe ni bloquea.
export async function checkProfileHealth(cwd = process.cwd()) {
  const profile = await readProfile(cwd)
  if (!profile) return { present: false, entries: 0, ambiguous: [], stale: [] }
  const list = Object.entries(profile.entries ?? {})
  const ambiguous = list.filter(([, e]) => e?.mode === 'ambiguous').map(([f]) => f)
  const stale = list.filter(([, e]) => entryExpired(e)).map(([f]) => f)
  return { present: true, entries: list.length, ambiguous, stale }
}

async function acquireProfileLock(cwd) {
  const file = join(cwd, PROFILE_LOCK_FILE)
  await ensureDir(join(cwd, '.harness'))
  const tryWrite = () => writeFile(file, String(process.pid), { encoding: 'utf8', flag: 'wx' })
  const release = async () => { await remove(file).catch(() => {}) }
  try {
    await tryWrite()
    return release
  } catch (err) {
    if (err.code !== 'EEXIST') return null
    const info = await stat(file).catch(() => null)
    if (info && Date.now() - info.mtimeMs > PROFILE_LOCK_STALE_MS) {
      await remove(file).catch(() => {})
      try {
        await tryWrite()
        return release
      } catch {
        return null
      }
    }
    return null
  }
}

export async function writeProfile(cwd, profile) {
  const file = profilePath(cwd)
  await ensureDir(join(cwd, '.harness'))
  const release = await acquireProfileLock(cwd)
  if (!release) throw new Error(`${PROFILE_LOCK_FILE} ocupado — otra escritura de perfil en curso`)
  try {
    // Backup antes de reemplazar (18.5).
    if (await pathExists(file)) {
      await ensureDir(join(cwd, '.harness', 'backups'))
      const backup = await readFile(file, 'utf8').catch(() => '')
      await writeFile(join(cwd, '.harness', 'backups', `profile-${profileStamp()}.json`), backup, 'utf8')
    }
    // Escritura atómica: temporal + rename.
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
    await writeFile(tmp, JSON.stringify(profile, null, 2) + '\n', 'utf8')
    await rename(tmp, file)
  } finally {
    await release()
  }
}
