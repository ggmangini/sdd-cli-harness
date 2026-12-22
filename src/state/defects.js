import fsExtra from 'fs-extra'
import { join, dirname } from 'path'
import { randomUUID } from 'crypto'

const { pathExists, readFile, writeFile, ensureDir, rename, remove } = fsExtra

export const DEFECT_KINDS = [
  'check_defect',
  'instrument_suspect',
  'artifact_invalid',
  'environment_blocked',
  'not_run',
  'budget_exceeded',
  'product_failed',
]

export function defectsPath(ticketId, cwd = process.cwd()) {
  return join(cwd, 'progress', ticketId, 'defects.json')
}

async function atomicWrite(file, data) {
  await ensureDir(dirname(file))
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  await writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8')
  try {
    await rename(tmp, file)
  } catch {
    await remove(file).catch(() => {})
    await rename(tmp, file)
  }
}

export async function readDefects(ticketId, cwd = process.cwd()) {
  const file = defectsPath(ticketId, cwd)
  if (!await pathExists(file)) return []
  try {
    const raw = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
    return Array.isArray(raw) ? raw : []
  } catch {
    return []
  }
}

function defectKey(defect) {
  return [
    defect.kind,
    defect.owner,
    defect.command ?? '',
    defect.artifact ?? '',
  ].join('::')
}

// Un defecto con dueño explícito. Dedupe por kind+owner+comando/evidencia para
// que un retry no infle la lista; el último estado/evidencia actualiza el
// registro abierto.
export async function appendDefect(ticketId, defect, cwd = process.cwd()) {
  const list = await readDefects(ticketId, cwd)
  const key = defectKey(defect)
  const idx = list.findIndex(item => item.status === 'open' && defectKey(item) === key)
  const entry = {
    id: idx >= 0 ? list[idx].id : randomUUID(),
    at: new Date().toISOString(),
    status: 'open',
    ...defect,
  }
  if (idx >= 0) list[idx] = { ...list[idx], ...entry }
  else list.push(entry)
  await atomicWrite(defectsPath(ticketId, cwd), list)
  return list
}

export async function resolveDefect(ticketId, id, cwd = process.cwd()) {
  const list = await readDefects(ticketId, cwd)
  const next = list.map(item => item.id === id
    ? { ...item, status: 'resolved', resolved_at: new Date().toISOString() }
    : item)
  await atomicWrite(defectsPath(ticketId, cwd), next)
  return next
}

export async function resolveDefectsBefore(ticketId, beforeIso, {
  cwd = process.cwd(),
  gate = null,
  kinds = null,
} = {}) {
  const list = await readDefects(ticketId, cwd)
  const before = Date.parse(beforeIso)
  const allowed = Array.isArray(kinds) ? new Set(kinds) : null
  let changed = false
  const next = list.map(item => {
    if (item.status === 'resolved') return item
    if (gate && item.gate && item.gate !== gate) return item
    if (allowed && !allowed.has(item.kind)) return item
    const at = Date.parse(item.at)
    if (Number.isFinite(before) && Number.isFinite(at) && at >= before) return item
    changed = true
    return {
      ...item,
      status: 'resolved',
      resolved_at: new Date().toISOString(),
      resolved_by: gate ? `gate:${gate}` : 'gate',
    }
  })
  if (changed) await atomicWrite(defectsPath(ticketId, cwd), next)
  return next
}

export async function resolveDefectsByKind(ticketId, kind, {
  cwd = process.cwd(),
  resolvedBy = 'cli',
  resolution = null,
} = {}) {
  const list = await readDefects(ticketId, cwd)
  let changed = false
  const next = list.map(item => {
    if (item.status === 'resolved' || item.kind !== kind) return item
    changed = true
    return {
      ...item,
      status: 'resolved',
      resolved_at: new Date().toISOString(),
      resolved_by: resolvedBy,
      ...(resolution ? { resolution } : {}),
    }
  })
  if (changed) await atomicWrite(defectsPath(ticketId, cwd), next)
  return { list: next, changed }
}

export async function resolveInstrumentSuspects(ticketId, {
  commands = null,
  resolution = 'revalidated',
} = {}, cwd = process.cwd()) {
  const list = await readDefects(ticketId, cwd)
  const wanted = Array.isArray(commands) ? new Set(commands.filter(Boolean)) : null
  let changed = false
  const next = list.map(item => {
    if (item.status === 'resolved' || item.kind !== 'instrument_suspect') return item
    if (wanted && item.command && !wanted.has(item.command)) return item
    changed = true
    return {
      ...item,
      status: 'resolved',
      resolved_at: new Date().toISOString(),
      resolved_by: 'gate:tests',
      resolution,
    }
  })
  if (changed) await atomicWrite(defectsPath(ticketId, cwd), next)
  return next
}

export function openDefects(defects = []) {
  return defects.filter(defect => defect.status !== 'resolved')
}

export function formatDefect(defect) {
  const where = defect.command
    ? ` — \`${defect.command}\``
    : defect.artifact
      ? ` — ${defect.artifact}`
      : ''
  return `[${defect.kind} → ${defect.owner}] ${defect.description ?? defect.error ?? defect.next_action ?? 'defecto'}${where}`
}
