import { appendTimelineEvent } from './ticketTimeline.js'

// ─── Contrato genérico de eventos de agente/sesión ───────────────────────────
// Sin nombres de plataforma: adaptadores (hooks/plugins) y workers del CLI
// escriben el mismo contrato en metadata de ejecución. `timeline.jsonl` es
// durable por ticket; `.harness/telemetry/tools.jsonl` es local y es donde los
// adaptadores externos dejan eventos y actividad observada.

export const AGENT_EVENT_TYPES = [
  'agent.start',
  'agent.end',
  'agent.error',
  'agent.continue_failed',
]

export const AGENT_OUTCOMES = ['running', 'ok', 'failed', 'timeout', 'blocked', 'no_worker', 'cancelled']
export const AGENT_SOURCES = ['cli-worker', 'cli-observer', 'external-hook']

const ROLE_PHASES = {
  discovery: 'discovery',
  arquitecto: 'docs',
  spec_author: 'docs',
  implementer: 'implementation',
  programador: 'implementation',
  qa: 'qa',
  reviewer: 'review',
  leader: 'merge',
}

export function phaseForRole(role) {
  const key = String(role ?? '').trim().toLowerCase()
  return ROLE_PHASES[key] ?? null
}

function finiteNumber(value) {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function nullableString(value) {
  if (value === null || value === undefined) return null
  const text = String(value).trim()
  return text ? text : null
}

export function normalizeAgentEvent(input = {}) {
  const ts = String(input.ts ?? input.at ?? new Date().toISOString())
  const event = String(input.event ?? 'agent.end')
  const role = nullableString(input.role ?? input.agent)
  return {
    ts,
    ticket: nullableString(input.ticket),
    role,
    phase: nullableString(input.phase ?? (role ? phaseForRole(role) : null)),
    session_id: nullableString(input.session_id ?? input.sessionId ?? input.sessionID),
    parent_session_id: nullableString(
      input.parent_session_id ?? input.parentSessionId ?? input.parentSessionID
    ),
    event,
    outcome: String(input.outcome ?? (event === 'agent.start' ? 'running' : 'failed')),
    reason: nullableString(input.reason),
    duration_ms: finiteNumber(input.duration_ms ?? input.durationMs),
    source: String(input.source ?? 'cli-worker'),
  }
}

export function isAgentLifecycleEvent(entry = {}) {
  const event = String(entry?.event ?? '')
  return AGENT_EVENT_TYPES.includes(event) || event.startsWith('agent.')
}

export function isExternalSource(source) {
  return Boolean(source) && !['cli-worker', 'cli-observer'].includes(String(source))
}

// Puro: traduce el resultado de un worker CLI al outcome/reason del contrato.
export function agentOutcomeFromRun(res = {}) {
  const code = Number(res.code ?? res.exit_code ?? 0)
  const failureKind = res.failureKind ?? res.failure_kind ?? null
  const timedOut = Boolean(res.timedOut || res.stalled || res.queueTimedOut)
  if (code === 0 && !timedOut) return { outcome: 'ok', reason: null }
  if (timedOut || code === 124 || code === 125 ||
    ['tool_timeout', 'tool_stalled', 'tool_queue_timeout'].includes(failureKind)) {
    return { outcome: 'timeout', reason: failureKind || res.outcome || 'timeout' }
  }
  if (res.environmentBlocked === true || failureKind === 'environment_blocked' || code === 127) {
    return { outcome: 'blocked', reason: failureKind || res.outcome || 'environment_blocked' }
  }
  return {
    outcome: 'failed',
    reason: (failureKind && failureKind !== 'ok' ? failureKind : null) ||
      res.outcome || `exit_${Number.isFinite(code) ? code : 'unknown'}`,
  }
}

export async function appendAgentEvent(cwd, ticketId, event = {}) {
  const id = nullableString(ticketId ?? event.ticket)
  const normalized = normalizeAgentEvent({
    ...event,
    ticket: event.ticket ?? id ?? null,
  })
  if (!id) return normalized
  await appendTimelineEvent(cwd, id, {
    ...normalized,
    at: normalized.ts,
    command: 'agent',
    agent: event.agent ?? normalized.role ?? 'agent',
    durationMs: normalized.duration_ms,
  }).catch(() => {})
  return normalized
}

export function summarizeRuns(runs = []) {
  const summary = {
    total: Array.isArray(runs) ? runs.length : 0,
    active: 0,
    byStatus: {},
    byOutcome: {},
  }
  for (const run of runs ?? []) {
    if (run?.status === 'running') summary.active++
    const status = String(run?.status ?? 'unknown')
    summary.byStatus[status] = (summary.byStatus[status] ?? 0) + 1
    const outcome = run?.outcome
    if (outcome) summary.byOutcome[String(outcome)] = (summary.byOutcome[String(outcome)] ?? 0) + 1
  }
  return summary
}
