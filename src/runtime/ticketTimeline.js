import { appendFile, mkdir, readFile } from 'fs/promises'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { reapChildren } from '../utils/process.js'

// ─── Timeline durable por ticket ──────────────────────────────────────────────
// `progress/<ticket>/timeline.jsonl` es metadata de ejecución, no estado del
// ticket. Se commitea con la carpeta del ticket (mergeScope), a diferencia de
// `.harness/` que es tooling local. Sin prompts, sin outputs, sin secretos.

export function timelinePath(cwd, ticketId) {
  const safe = String(ticketId ?? '').replace(/[^\w.-]+/g, '_')
  return join(cwd, 'progress', safe, 'timeline.jsonl')
}

export function normalizeTimelineEvent(event = {}) {
  return {
    at: event.at ?? new Date().toISOString(),
    command: String(event.command ?? 'unknown'),
    phase: String(event.phase ?? 'unknown'),
    agent: event.agent ? String(event.agent) : null,
    event: String(event.event ?? 'event'),
    durationMs: Number.isFinite(event.durationMs) ? Number(event.durationMs) : null,
    outcome: String(event.outcome ?? 'unknown'),
  }
}

export async function appendTimelineEvent(cwd, ticketId, event = {}) {
  const id = String(ticketId ?? '').trim()
  if (!id) return null
  const entry = normalizeTimelineEvent(event)
  const file = timelinePath(cwd, id)
  await mkdir(dirname(file), { recursive: true })
  await appendFile(file, JSON.stringify(entry) + '\n', 'utf8')
  return entry
}

export async function readTimeline(cwd, ticketId, { limit = 500 } = {}) {
  const id = String(ticketId ?? '').trim()
  if (!id) return []
  try {
    const raw = await readFile(timelinePath(cwd, id), 'utf8')
    return raw.split('\n')
      .map(line => line.trim())
      .filter(Boolean)
      .slice(-limit)
      .map(line => {
        try { return JSON.parse(line) } catch { return null }
      })
      .filter(Boolean)
  } catch {
    return []
  }
}

// Puro: agrega eventos sin sumar tiempos solapados entre agentes.
export function summarizeTimeline(events = []) {
  const commands = new Map()
  const agents = new Map()
  let firstAt = null
  let lastAt = null
  for (const event of events) {
    if (!event?.at) continue
    if (!firstAt || event.at < firstAt) firstAt = event.at
    if (!lastAt || event.at > lastAt) lastAt = event.at
    const target = event.agent ? agents : commands
    const key = event.agent ? String(event.agent) : String(event.command ?? 'unknown')
    const current = target.get(key) ?? { runs: 0, durationMs: 0 }
    current.runs++
    if (Number.isFinite(event.durationMs)) current.durationMs += Number(event.durationMs)
    target.set(key, current)
  }
  return {
    events: events.length,
    firstAt,
    lastAt,
    commands: Object.fromEntries(commands),
    agents: Object.fromEntries(agents),
  }
}

export function formatTimelineSummary(summary = {}) {
  const lines = []
  if (summary.firstAt || summary.lastAt) {
    lines.push(`ventana: ${summary.firstAt ?? '?'} → ${summary.lastAt ?? '?'}`)
  }
  for (const [name, data] of Object.entries(summary.commands ?? {})) {
    lines.push(`comando ${name}: ${data.runs} ejecución(es), ${data.durationMs} ms`)
  }
  for (const [name, data] of Object.entries(summary.agents ?? {})) {
    lines.push(`agente ${name}: ${data.runs} ejecución(es), ${data.durationMs} ms`)
  }
  return lines
}

// Trackers activos: el cierre necesita escribir `command.end` antes del commit
// de bookkeeping para que el evento quede dentro del mismo commit. El hook de
// `exit` sigue siendo el fallback para comandos que no lo hacen explícito.
const activeTrackers = new Set()

// Corrige el outcome del último command.end (p. ej. si el commit de bookkeeping
// falla después de haberlo escrito con ok). Best-effort, solo texto local.
export function markLastCommandOutcome(cwd, ticketId, outcome = 'failed') {
  const id = String(ticketId ?? '').trim()
  if (!id) return false
  const file = timelinePath(cwd, id)
  if (!existsSync(file)) return false
  try {
    const lines = readFileSync(file, 'utf8').split('\n').filter(line => line.trim())
    for (let i = lines.length - 1; i >= 0; i--) {
      let event = null
      try { event = JSON.parse(lines[i]) } catch { continue }
      if (event?.event !== 'command.end') continue
      event.outcome = String(outcome)
      lines[i] = JSON.stringify(event)
      writeFileSync(file, lines.join('\n') + '\n', 'utf8')
      return true
    }
  } catch { /* observabilidad best-effort */ }
  return false
}

export function finishActiveTimelines(code = process.exitCode ?? 0) {
  for (const finish of [...activeTrackers]) finish(code)
}

// Registra el inicio y el fin de un comando. El fin se escribe en el evento
// `exit` para que también quede registrado cuando el comando usa process.exit.
export function trackCommand(command, ticketId, cwd = process.cwd()) {
  const id = String(ticketId ?? '').trim()
  if (!id) return { finish: () => {} }
  const started = Date.now()
  const file = timelinePath(cwd, id)
  const writeSync = (event) => {
    try {
      mkdirSync(dirname(file), { recursive: true })
      appendFileSync(file, JSON.stringify(normalizeTimelineEvent(event)) + '\n', 'utf8')
    } catch { /* la observabilidad nunca rompe el comando */ }
  }
  if (!existsSync(dirname(file))) {
    try { mkdirSync(dirname(file), { recursive: true }) } catch { /* best-effort */ }
  }
  writeSync({
    at: new Date(started).toISOString(),
    command,
    phase: 'start',
    event: 'command.start',
    outcome: 'running',
  })
  let finished = false
  const onSignal = (signal) => {
    const code = signal === 'SIGTERM' ? 143 : 130
    reapChildren()
    finish(code, 'aborted')
    process.exit(code)
  }
  const finish = (code = process.exitCode ?? 0, outcome = null) => {
    if (finished) return
    finished = true
    activeTrackers.delete(finish)
    process.removeListener('SIGINT', onSignal)
    process.removeListener('SIGTERM', onSignal)
    writeSync({
      at: new Date().toISOString(),
      command,
      phase: 'end',
      event: 'command.end',
      durationMs: Date.now() - started,
      outcome: outcome ?? (Number(code) === 0 ? 'ok' : `exit_${code}`),
    })
  }
  activeTrackers.add(finish)
  process.once('exit', finish)
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)
  return { finish }
}

// Lectura síncrona para `status` (no bloquea el comando).
export function readTimelineSync(cwd, ticketId, { limit = 500 } = {}) {
  const id = String(ticketId ?? '').trim()
  if (!id) return []
  try {
    return readFileSync(timelinePath(cwd, id), 'utf8')
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean)
      .slice(-limit)
      .map(line => {
        try { return JSON.parse(line) } catch { return null }
      })
      .filter(Boolean)
  } catch {
    return []
  }
}
