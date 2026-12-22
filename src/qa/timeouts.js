import fsExtra from 'fs-extra'
import { join } from 'path'

const { ensureDir, pathExists, readFile, writeFile } = fsExtra

export const TIMEOUTS_FILE = '.harness/timeouts.json'
export const MIN_TIMEOUT_MS = 60 * 1000
export const MAX_TIMEOUT_MS = 30 * 60 * 1000
const MAX_SAMPLES = 50
const WINDOW = 20

function clamp(ms) {
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, ms))
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]
}

// Medidor de timeout (M2.3 / M19.2). Puro. Toma las últimas 20 corridas de
// suite terminadas (`passed|failed`), excluye timeout/abortos/environment_blocked.
// Con ≥5 muestras: p95×2; si no: max×2. Clamp 60s–30min. Sin historial:
// default del runner o null (nunca inventa un número).
export function measureTimeout({ entries = [], runnerDefault = null } = {}) {
  const samples = (entries ?? [])
    .filter(e => e && e.kind === 'suite')
    .filter(e => e.status === 'passed' || e.status === 'failed')
    .map(e => Number(e.duration_ms))
    .filter(n => Number.isFinite(n) && n > 0)
    .slice(-WINDOW)

  if (samples.length === 0) {
    if (runnerDefault != null && Number.isFinite(Number(runnerDefault))) {
      return { timeout_ms: clamp(Number(runnerDefault)), source: 'runner-default', sample: 0 }
    }
    return { timeout_ms: null, source: 'no-history', sample: 0 }
  }

  const base = samples.length >= 5 ? percentile(samples, 95) : Math.max(...samples)
  return {
    timeout_ms: clamp(Math.round(base * 2)),
    source: samples.length >= 5 ? 'measured-p95' : 'measured-max',
    sample: samples.length,
  }
}

// ─── Persistencia global por comando (.harness/timeouts.json) ────────────────

export async function readTimeoutSamples(cwd = process.cwd()) {
  const file = join(cwd, TIMEOUTS_FILE)
  if (!await pathExists(file)) return {}
  try {
    const raw = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  } catch {
    return {}
  }
}

export async function appendTimeoutSamples(cwd, entries = []) {
  const valid = (entries ?? []).filter(entry => {
    const key = String(entry?.command ?? '').trim()
    const dur = Number(entry?.duration_ms)
    return key && Number.isFinite(dur) && dur > 0 && ['passed', 'failed'].includes(entry?.status)
  })
  if (valid.length === 0) return
  const samples = await readTimeoutSamples(cwd)
  for (const entry of valid) {
    const key = String(entry.command).trim()
    const list = Array.isArray(samples[key]) ? samples[key] : []
    list.push({
      at: entry.at ?? new Date().toISOString(),
      duration_ms: Math.round(Number(entry.duration_ms)),
      status: entry.status,
    })
    samples[key] = list.slice(-MAX_SAMPLES)
  }
  await ensureDir(join(cwd, '.harness'))
  await writeFile(join(cwd, TIMEOUTS_FILE), JSON.stringify(samples, null, 2) + '\n', 'utf8')
}

export async function appendTimeoutSample(cwd, entry = {}) {
  await appendTimeoutSamples(cwd, [entry])
}

export async function measureTimeoutForCommand(cwd, command, runnerDefault = null) {
  const samples = await readTimeoutSamples(cwd)
  const entries = (samples[String(command ?? '').trim()] ?? [])
    .map(s => ({ kind: 'suite', status: s.status, duration_ms: s.duration_ms }))
  return measureTimeout({ entries, runnerDefault })
}
