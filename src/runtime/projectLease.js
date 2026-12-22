import { readFile, writeFile, rename, mkdir, open, rm, stat } from 'fs/promises'
import { dirname, join } from 'path'
import { isProcessAlive } from './pid.js'

// Lease de proyecto: serializa escritores globales (setup, migrate, tooling,
// deploy) y también a los writers de ticket. Vive en `.harness/`, no en el
// ticket, porque el recurso protegido es el proyecto.
export const PROJECT_LEASE = join('.harness', 'writer_lease.json')
export const PROJECT_LEASE_LOCK = join('.harness', 'writer_lease.lock')
const LOCK_RETRIES = 50
const LOCK_DELAY_MS = 20
const STALE_LOCK_MS = 10_000
const TTL_MS = 60 * 60 * 1000

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const leasePath = cwd => join(cwd, PROJECT_LEASE)
const lockPath = cwd => join(cwd, PROJECT_LEASE_LOCK)

async function readLease(cwd) {
  try {
    return JSON.parse((await readFile(leasePath(cwd), 'utf8')).replace(/^\uFEFF/, ''))
  } catch {
    return null
  }
}

async function atomicWrite(file, value) {
  await mkdir(dirname(file), { recursive: true }).catch(() => {})
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8')
  await rename(tmp, file).catch(async () => {
    await writeFile(file, JSON.stringify(value, null, 2) + '\n', 'utf8')
    await rm(tmp, { force: true }).catch(() => {})
  })
}

async function withLock(cwd, fn) {
  await mkdir(join(cwd, '.harness'), { recursive: true }).catch(() => {})
  const lock = lockPath(cwd)
  for (let i = 0; i < LOCK_RETRIES; i++) {
    try {
      const handle = await open(lock, 'wx')
      await handle.writeFile(String(process.pid)).catch(() => {})
      try { return await fn() } finally {
        await handle.close().catch(() => {})
        await rm(lock, { force: true }).catch(() => {})
      }
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err
      try {
        const info = await stat(lock)
        if (Date.now() - info.mtimeMs > STALE_LOCK_MS) {
          await rm(lock, { force: true }).catch(() => {})
          continue
        }
      } catch { /* el lock desapareció: reintentar */ }
      await sleep(LOCK_DELAY_MS)
    }
  }
  return null
}

export async function readProjectLease(cwd = process.cwd()) {
  const lease = await readLease(cwd)
  if (!lease) return null
  return { ...lease, pid_alive: isProcessAlive(lease.pid) }
}

export async function acquireProjectLease({
  owner,
  runId = null,
  pid = process.pid,
  ttlMs = TTL_MS,
} = {}, cwd = process.cwd()) {
  let result = { acquired: false, lease: null }
  await withLock(cwd, async () => {
    const existing = await readLease(cwd)
    const expired = existing?.expires_at && Date.parse(existing.expires_at) <= Date.now()
    const stale = existing?.pid && !isProcessAlive(existing.pid)
    if (existing && existing.owner !== owner && !expired && !stale) {
      result = { acquired: false, lease: existing }
      return
    }
    const lease = {
      scope: 'project',
      owner: owner ?? 'unknown',
      run_id: runId,
      pid,
      acquired_at: existing?.owner === owner ? existing.acquired_at : new Date().toISOString(),
      expires_at: new Date(Date.now() + ttlMs).toISOString(),
    }
    await atomicWrite(leasePath(cwd), lease)
    result = { acquired: true, lease }
  })
  return result
}

export async function releaseProjectLease({ owner } = {}, cwd = process.cwd()) {
  let released = false
  await withLock(cwd, async () => {
    const existing = await readLease(cwd)
    if (!existing) {
      released = true
      return
    }
    if (existing.owner !== owner) return
    await rm(leasePath(cwd), { force: true }).catch(() => {})
    released = true
  })
  return { released, lease: await readLease(cwd) }
}

export async function renewProjectLease({
  owner,
  runId = null,
  ttlMs = TTL_MS,
} = {}, cwd = process.cwd()) {
  let renewed = false
  await withLock(cwd, async () => {
    const existing = await readLease(cwd)
    if (!existing || existing.owner !== owner) return
    const lease = {
      ...existing,
      run_id: runId ?? existing.run_id,
      expires_at: new Date(Date.now() + ttlMs).toISOString(),
    }
    await atomicWrite(leasePath(cwd), lease)
    renewed = true
  })
  return { renewed, lease: await readLease(cwd) }
}
