import fsExtra from 'fs-extra'
import { join, dirname } from 'path'

const { ensureDir, appendFile, readFile, pathExists } = fsExtra

// ─── Eventos de progreso por fase (HC-23) ───────────────────────────────────
// Log local (ignorado por git) para que un comando largo no quede en silencio.
// No reemplaza el estado del ticket: es observabilidad de ejecución.

export function progressLogPath(cwd, ticketId = 'global') {
  const safe = String(ticketId || 'global').replace(/[^\w.-]+/g, '_')
  return join(cwd, '.harness', 'logs', `${safe}.jsonl`)
}

export async function emitProgress(cwd, event = {}) {
  const ticketId = event.ticket ?? event.ticketId ?? 'global'
  const file = progressLogPath(cwd, ticketId)
  const entry = {
    ts: new Date().toISOString(),
    ticket: ticketId,
    phase: event.phase ?? null,
    event: event.event ?? 'progress',
    detail: event.detail ?? null,
    ...event,
    ts: new Date().toISOString(),
  }
  try {
    await ensureDir(dirname(file))
    await appendFile(file, JSON.stringify(entry) + '\n', 'utf8')
  } catch { /* logging no debe romper el flujo */ }
  return entry
}

export async function readProgressEvents(cwd, ticketId = null, { limit = 50 } = {}) {
  const file = progressLogPath(cwd, ticketId ?? 'global')
  if (!await pathExists(file)) return []
  try {
    const lines = (await readFile(file, 'utf8')).split('\n').filter(Boolean)
    return lines.slice(-limit).map(line => {
      try { return JSON.parse(line) } catch { return null }
    }).filter(Boolean)
  } catch {
    return []
  }
}

export async function lastProgressEvent(cwd, ticketId = null) {
  const events = await readProgressEvents(cwd, ticketId, { limit: 1 })
  return events[0] ?? null
}

// Heartbeat para comandos largos: imprime y registra un evento cada intervalo.
export function startHeartbeat(cwd, {
  ticketId = 'global',
  phase = 'running',
  intervalMs = 15_000,
  onTick = null,
} = {}) {
  let stopped = false
  const tick = () => {
    if (stopped) return
    void emitProgress(cwd, {
      ticket: ticketId,
      phase,
      event: 'heartbeat',
      detail: 'proceso en curso',
    })
    if (typeof onTick === 'function') {
      try { onTick() } catch { /* el heartbeat nunca rompe el flujo */ }
    }
  }
  const timer = setInterval(tick, intervalMs)
  if (typeof timer.unref === 'function') timer.unref()
  return () => {
    stopped = true
    clearInterval(timer)
  }
}
