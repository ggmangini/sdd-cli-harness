import fsExtra from 'fs-extra'
import { join } from 'path'
import {
  isAgentLifecycleEvent,
  isExternalSource,
  normalizeAgentEvent,
} from './agentEvents.js'

const { readFile } = fsExtra

export const TELEMETRY_FILE = '.harness/telemetry/tools.jsonl'

export async function readTelemetry(cwd = process.cwd()) {
  try {
    const raw = await readFile(join(cwd, TELEMETRY_FILE), 'utf8')
    return raw.split('\n').map(line => {
      const text = line.trim()
      if (!text) return null
      try { return JSON.parse(text) } catch { return null }
    }).filter(Boolean)
  } catch {
    return []
  }
}

export async function readAgentEvents(cwd = process.cwd(), { ticket = null } = {}) {
  const entries = await readTelemetry(cwd)
  return entries
    .filter(isAgentLifecycleEvent)
    .map(normalizeAgentEvent)
    .filter(event => !ticket || !event.ticket || event.ticket === ticket)
}

export function summarizeTelemetry(entries = []) {
  const summary = {
    runs: 0,
    queueMs: 0,
    execMs: 0,
    modelMs: 0,
    modelKnown: 0,
    byOutcome: {},
    byFailureKind: {},
    environmentBlocked: 0,
    infraError: 0,
    agentEvents: 0,
    externalEvents: 0,
    externalUntracked: 0,
    continueFailed: 0,
    byAgentEvent: {},
    byAgentRole: {},
  }
  const lifecycleSessions = new Set()
  const untrackedSessions = new Set()
  let untrackedWithoutSession = 0

  for (const entry of entries) {
    if (isAgentLifecycleEvent(entry)) {
      const event = normalizeAgentEvent(entry)
      summary.agentEvents++
      summary.byAgentEvent[event.event] = (summary.byAgentEvent[event.event] ?? 0) + 1
      if (event.role) {
        summary.byAgentRole[event.role] = (summary.byAgentRole[event.role] ?? 0) + 1
      }
      if (event.event === 'agent.continue_failed') summary.continueFailed++
      if (isExternalSource(event.source)) summary.externalEvents++
      if (event.session_id) lifecycleSessions.add(String(event.session_id))
      continue
    }
    summary.runs++
    summary.queueMs += Number(entry.queue_ms ?? 0) || 0
    summary.execMs += Number(entry.exec_ms ?? 0) || 0
    if (Number.isFinite(entry.model_ms)) {
      summary.modelMs += Number(entry.model_ms) || 0
      summary.modelKnown++
    }
    const outcome = entry.outcome ?? 'unknown'
    summary.byOutcome[outcome] = (summary.byOutcome[outcome] ?? 0) + 1
    const kind = entry.failureKind ?? entry.failure_kind ?? 'unknown'
    summary.byFailureKind[kind] = (summary.byFailureKind[kind] ?? 0) + 1
    if (entry.environmentBlocked === true || kind === 'environment_blocked') summary.environmentBlocked++
    if (entry.infraError === true) summary.infraError++
    if (entry.external_untracked === true || entry.subagent === true) {
      const sessionId = entry.session_id ?? entry.sessionId ?? entry.sessionID
      if (sessionId) untrackedSessions.add(String(sessionId))
      else untrackedWithoutSession++
    }
  }

  let untrackedSessionsWithoutLifecycle = 0
  for (const sessionId of untrackedSessions) {
    if (!lifecycleSessions.has(sessionId)) untrackedSessionsWithoutLifecycle++
  }
  summary.externalUntracked = untrackedWithoutSession + untrackedSessionsWithoutLifecycle
  return summary
}

export function formatTelemetrySummary(summary) {
  const hasActivity = summary.runs > 0 || summary.agentEvents > 0 || summary.externalUntracked > 0
  const runLabel = summary.runs > 0
    ? `${summary.runs} ejecución(es)`
    : (hasActivity ? 'sin ejecuciones CLI locales' : '0 ejecución(es)')
  const lines = [
    `telemetría: ${runLabel} | cola ${summary.queueMs} ms | ejecución ${summary.execMs} ms`,
  ]
  if (summary.runs > 0) {
    const kinds = Object.entries(summary.byFailureKind)
      .map(([kind, count]) => `${kind}=${count}`)
      .join(', ')
    lines.push(`resultados: ${kinds || 'sin datos'}`)
    lines.push(`entorno bloqueado: ${summary.environmentBlocked} | infra: ${summary.infraError}`)
    if (summary.modelKnown > 0) {
      lines.push(`modelo: ${summary.modelMs} ms (${summary.modelKnown} con dato)`)
    } else {
      lines.push('modelo: sin dato (el runner no emite eventos de modelo)')
    }
  }
  if (summary.agentEvents > 0) {
    lines.push(
      `agentes: ${summary.agentEvents} evento(s) | externos: ${summary.externalEvents ?? 0}` +
      ` | continuaciones fallidas: ${summary.continueFailed ?? 0}`
    )
  }
  if (summary.externalUntracked > 0) {
    lines.push(`subagentes sin lifecycle reportado (external_untracked): ${summary.externalUntracked}`)
  }
  return lines
}
