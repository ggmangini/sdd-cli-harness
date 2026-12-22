import fsExtra from 'fs-extra'
import { join, dirname } from 'path'

const { ensureDir, writeFile, readFile, remove, stat } = fsExtra
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

function safeName(name) {
  return String(name ?? 'matrix').replace(/[^a-zA-Z0-9._-]+/g, '_')
}

export class ResourceLockedError extends Error {
  constructor(message, { lockPath = null, pid = null, ageMs = null } = {}) {
    super(message)
    this.name = 'ResourceLockedError'
    this.kind = 'environment_blocked'
    this.owner = 'human'
    this.retryable = true
    this.lockPath = lockPath
    this.pid = pid
    this.ageMs = ageMs
  }
}

export function isPidAlive(pid) {
  const value = Number(pid)
  if (!Number.isInteger(value) || value <= 0) return false
  try {
    process.kill(value, 0)
    return true
  } catch (err) {
    return err?.code === 'EPERM'
  }
}

export function resourceLockPath(name, cwd = process.cwd()) {
  return join(cwd, '.harness', 'locks', `${safeName(name)}.lock`)
}

export async function acquireResourceLock(name, {
  cwd = process.cwd(),
  timeoutMs = 120000,
  staleMs = 10 * 60 * 1000,
  pollMs = 200,
} = {}) {
  const file = resourceLockPath(name, cwd)
  await ensureDir(dirname(file))
  const start = Date.now()
  while (true) {
    try {
      await writeFile(file, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), { flag: 'wx' })
      return async () => { await remove(file).catch(() => {}) }
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err
      const info = await stat(file).catch(() => null)
      const raw = await readFile(file, 'utf8').catch(() => '')
      let lock = null
      try { lock = JSON.parse(raw) } catch { /* lock legacy o ilegible */ }
      const pid = Number(lock?.pid)
      const ageMs = info ? Date.now() - info.mtimeMs : null
      const alive = Number.isInteger(pid) && pid > 0 ? isPidAlive(pid) : null
      if (alive === false) {
        await remove(file).catch(() => {})
        continue
      }
      if (alive !== true && info && ageMs > staleMs) {
        await remove(file).catch(() => {})
        continue
      }
      if (Date.now() - start >= timeoutMs) {
        throw new ResourceLockedError(`Lock ocupado: ${file}`, { lockPath: file, pid, ageMs })
      }
      await sleep(pollMs)
    }
  }
}

export async function withResourceLock(name, fn, options = {}) {
  const release = await acquireResourceLock(name, options)
  try {
    return await fn()
  } finally {
    await release()
  }
}

export function matrixHasExclusive(qaMatrix = {}) {
  const tests = [...(qaMatrix?.automated_tests ?? []), ...(qaMatrix?.manual_tests ?? [])]
  return tests.some(test => {
    if (test?.exclusive === true) return true
    return (test?.checks ?? []).some(entry =>
      typeof entry === 'object' && (entry?.exclusive === true || entry?.mutates === true)
    )
  })
}
