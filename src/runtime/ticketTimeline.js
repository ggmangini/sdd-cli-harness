import { appendFile, mkdir, readFile } from 'fs/promises'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { reapChildren } from '../utils/process.js'

// ─── Timeline durable por ticket ──────────────────────────────────────────────
// `progress/<ticket>/timeline.jsonl` es metadata de ejecución, no estado del
// ticket. Se commitea con la carpeta del ticket (mergeScope), a diferencia de
// `.harness/` que es tooling local. Sin prompts, sin outputs, sin secretos.
// El timeline incluye eventos externos (`agent.*` con `source: external-hook`)
// registrados por adaptadores en `.harness/telemetry/tools.jsonl`.

const TELEMETRY_FILE = join('.harness', 'telemetry', 'tools.jsonl')

function finiteNumber(value) {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

export function timelinePath(cwd, ticketId) {
  const safe = String(ticketId ?? '').replace(/[^\w.-]+/g, '_')
  return join(cwd, 'progress', safe, 'timeline.jsonl')
}

export function normalizeTimelineEvent(event = {}) {
  const at = event.at ?? event.ts ?? new Date().toISOString()
  const eventName = String(event.event ?? 'event')
  const durationMs = finiteNumber(event.durationMs ?? event.duration_ms)
  return {
    at,
    ts: event.ts ?? at,
    ticket: event.ticket ? String(event.ticket) : null,
    command: String(event.command ?? (eventName.startsWith('agent.') ? 'agent' : 'unknown')),
    phase: String(event.phase ?? 'unknown'),
    role: event.role ? String(event.role) : null,
    agent: event.agent ? String(event.agent) : null,
    session_id: event.session_id ?? event.sessionId ?? null,
    parent_session_id: event.parent_session_id ?? event.parentSessionId ?? null,
    run_id: event.run_id ?? null,
    event: eventName,
    durationMs,
    duration_ms: durationMs,
    outcome: String(event.outcome ?? 'unknown'),
    reason: event.reason ? String(event.reason) : null,
    source: event.source ? String(event.source) : null,
  }
}

export async function appendTimelineEvent(cwd, ticketId, event = {}) {
  const id = String(ticketId ?? '').trim()
  if (!id) return null
  const entry = normalizeTimelineEvent({ ...event, ticket: event.ticket ?? id })
  const file = timelinePath(cwd, id)
  await mkdir(dirname(file), { recursive: true })
  await appendFile(file, JSON.stringify(entry) + '\n', 'utf8')
  return entry
}

function parseJsonl(raw) {
  return raw.split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => {
      try { return JSON.parse(line) } catch { return null }
    })
    .filter(Boolean)
}

function externalAgentEventsSync(cwd, ticketId, limit = 500) {
  const id = String(ticketId ?? '').trim()
  if (!id) return []
  try {
    return parseJsonl(readFileSync(join(cwd, TELEMETRY_FILE), 'utf8'))
      .filter(entry => {
        if (!String(entry?.event ?? '').startsWith('agent.')) return false
        return entry?.ticket && String(entry.ticket) === id
      })
      .map(entry => normalizeTimelineEvent({
        ...entry,
        at: entry.at ?? entry.ts,
        ticket: entry.ticket ?? id,
        command: 'agent',
        agent: entry.agent ?? entry.role ?? 'agent',
        durationMs: entry.durationMs ?? entry.duration_ms ?? null,
      }))
      .slice(-limit)
  } catch {
    return []
  }
}

async function externalAgentEvents(cwd, ticketId, limit = 500) {
  const id = String(ticketId ?? '').trim()
  if (!id) return []
  try {
    const raw = await readFile(join(cwd, TELEMETRY_FILE), 'utf8')
    return parseJsonl(raw)
      .filter(entry => {
        if (!String(entry?.event ?? '').startsWith('agent.')) return false
        return entry?.ticket && String(entry.ticket) === id
      })
      .map(entry => normalizeTimelineEvent({
        ...entry,
        at: entry.at ?? entry.ts,
        ticket: entry.ticket ?? id,
        command: 'agent',
        agent: entry.agent ?? entry.role ?? 'agent',
        durationMs: entry.durationMs ?? entry.duration_ms ?? null,
      }))
      .slice(-limit)
  } catch {
    return []
  }
}

function mergeTimelineEvents(local, external, limit = 500) {
  const sortKey = event => String(event?.at ?? event?.ts ?? '')
  return [...local, ...external]
    .sort((a, b) => sortKey(a).localeCompare(sortKey(b)))
    .slice(-limit)
}

export async function readTimeline(cwd, ticketId, { limit = 500 } = {}) {
  const id = String(ticketId ?? '').trim()
  if (!id) return []
  let local = []
  try {
    local = parseJsonl(await readFile(timelinePath(cwd, id), 'utf8')).slice(-limit)
  } catch { local = [] }
  const external = await externalAgentEvents(cwd, id, limit)
  if (external.length === 0) return local
  return mergeTimelineEvents(local, external, limit)
}

// Puro: agrega eventos sin sumar tiempos solapados entre agentes.
export function summarizeTimeline(events = [], { externalUntracked = 0 } = {}) {
  const commands = new Map()
  const agents = new Map()
  let firstAt = null
  let lastAt = null
  const external = {
    events: 0,
    continueFailed: 0,
    errors: 0,
    untracked: Math.max(0, Number(externalUntracked) || 0),
  }
  for (const event of events) {
    const at = event?.at ?? event?.ts
    if (!at) continue
    if (!firstAt || at < firstAt) firstAt = at
    if (!lastAt || at > lastAt) lastAt = at
    const eventName = String(event.event ?? '')
    const isAgentEvent = Boolean(event.agent || event.role || eventName.startsWith('agent.'))
    const target = isAgentEvent ? agents : commands
    const key = isAgentEvent
      ? String(event.role ?? event.agent ?? 'agent')
      : String(event.command ?? 'unknown')
    const current = target.get(key) ?? { runs: 0, durationMs: 0 }
    current.runs++
    const duration = finiteNumber(event.durationMs ?? event.duration_ms)
    if (duration !== null) current.durationMs += duration
    target.set(key, current)
    if (eventName === 'agent.continue_failed') external.continueFailed++
    if (eventName === 'agent.error') external.errors++
    if (eventName === 'external_untracked') external.untracked++
    const source = String(event.source ?? '')
    if (source && !['cli-worker', 'cli-observer'].includes(source)) external.events++
  }
  return {
    events: events.length,
    firstAt,
    lastAt,
    commands: Object.fromEntries(commands),
    agents: Object.fromEntries(agents),
    external,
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
  const external = summary.external ?? {}
  if (external.events > 0) {
    lines.push(`eventos externos (external-hook): ${external.events}`)
  }
  if (external.continueFailed > 0) {
    lines.push(`re-delegaciones por continuación fallida: ${external.continueFailed}`)
  }
  if (external.errors > 0) {
    lines.push(`errores de agente: ${external.errors}`)
  }
  if (external.untracked > 0) {
    lines.push(`subagentes sin lifecycle reportado (external_untracked): ${external.untracked}`)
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
      appendFileSync(file, JSON.stringify(normalizeTimelineEvent({ ...event, ticket: id })) + '\n', 'utf8')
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
  let local = []
  try {
    local = parseJsonl(readFileSync(timelinePath(cwd, id), 'utf8')).slice(-limit)
  } catch { local = [] }
  const external = externalAgentEventsSync(cwd, id, limit)
  if (external.length === 0) return local
  return mergeTimelineEvents(local, external, limit)
}
