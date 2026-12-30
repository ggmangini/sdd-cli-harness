import { randomUUID } from 'crypto'
import { readTicketState, mutateTicketState } from '../state/ticketState.js'
import { getActive } from '../state/featureList.js'
import { isProcessAlive } from './pid.js'
import { acquireProjectLease, releaseProjectLease } from './projectLease.js'

function nowIso() {
  return new Date().toISOString()
}

export function newRunId(prefix = 'run') {
  return `${prefix}:${Date.now().toString(36)}:${randomUUID()}`
}

export async function registerRun(ticket, input = {}, cwd = process.cwd()) {
  const runId = input.runId ?? newRunId(input.role ?? 'agent')
  const run = {
    run_id: runId,
    role: input.role ?? null,
    owner: input.owner ?? null,
    session_id: input.session_id ?? null,
    parent_session_id: input.parent_session_id ?? null,
    command: input.command ?? null,
    pid: input.pid ?? null,
    parent_pid: input.parent_pid ?? process.ppid ?? null,
    status: 'running',
    outcome: null,
    reason: null,
    started_at: nowIso(),
    finished_at: null,
    exit_code: null,
    duration_ms: null,
    evidence: [],
  }
  const state = await mutateTicketState(ticket, current => ({
    ...current,
    runs: [...(current.runs ?? []), run],
  }), cwd)
  return { run, state }
}

export async function finishRun(ticket, runId, {
  status = 'completed',
  exitCode = null,
  durationMs = null,
  evidence = [],
  outcome = null,
  reason = null,
} = {}, cwd = process.cwd()) {
  const derivedOutcome = outcome ?? (
    status === 'completed' ? 'ok' : status === 'timeout' ? 'timeout' : status === 'failed' ? 'failed' : null
  )
  const state = await mutateTicketState(ticket, current => ({
    ...current,
    runs: (current.runs ?? []).map(run => run.run_id === runId
      ? {
        ...run,
        status,
        outcome: derivedOutcome,
        reason: reason ?? null,
        exit_code: exitCode,
        duration_ms: Number.isFinite(Number(durationMs)) ? Number(durationMs) : null,
        evidence: Array.isArray(evidence) ? evidence : [evidence].filter(Boolean),
        finished_at: nowIso(),
      }
      : run),
  }), cwd)
  return { state }
}

export async function activeRuns(ticket, cwd = process.cwd()) {
  const state = await readTicketState(ticket, cwd).catch(() => null)
  return (state?.runs ?? []).filter(run => run.status === 'running')
}

export { isProcessAlive }

export async function acquireWriterLease(ticket, { owner, runId = null, pid = process.pid, ttlMs = 60 * 60 * 1000 } = {}, cwd = process.cwd()) {
  const state = await mutateTicketState(ticket, current => {
    const existing = current.writer_lease
    const expired = existing?.expires_at && Date.parse(existing.expires_at) <= Date.now()
    const stale = existing && existing.pid && !isProcessAlive(existing.pid)
    if (existing && existing.owner !== owner && !expired && !stale) return current
    // Al reclamar un lease viejo, cierra runs huérfanos (PID muerto) para que
    // la evidencia no quede "running" para siempre.
    const runs = (current.runs ?? []).map(run => {
      if (run.status !== 'running') return run
      if (run.owner && run.owner === owner) return run
      if (run.pid && isProcessAlive(run.pid)) return run
      return { ...run, status: 'orphaned', finished_at: nowIso() }
    })
    return {
      ...current,
      runs,
      writer_lease: {
        owner: owner ?? 'unknown',
        run_id: runId,
        pid,
        acquired_at: existing?.owner === owner ? existing.acquired_at : nowIso(),
        expires_at: new Date(Date.now() + ttlMs).toISOString(),
      },
    }
  }, cwd)
  return {
    acquired: state.writer_lease?.owner === owner,
    lease: state.writer_lease ?? null,
    state,
  }
}

export async function renewWriterLease(ticket, {
  owner,
  runId = null,
  ttlMs = 60 * 60 * 1000,
} = {}, cwd = process.cwd()) {
  const state = await mutateTicketState(ticket, current => {
    if (!current.writer_lease || current.writer_lease.owner !== owner) return current
    return {
      ...current,
      writer_lease: {
        ...current.writer_lease,
        run_id: runId ?? current.writer_lease.run_id,
        expires_at: new Date(Date.now() + ttlMs).toISOString(),
      },
    }
  }, cwd)
  return {
    renewed: state.writer_lease?.owner === owner,
    lease: state.writer_lease ?? null,
    state,
  }
}

export async function releaseWriterLease(ticket, { owner } = {}, cwd = process.cwd()) {
  const state = await mutateTicketState(ticket, current => {
    if (current.writer_lease && current.writer_lease.owner !== owner) return current
    return { ...current, writer_lease: null }
  }, cwd)
  return { released: state.writer_lease === null, state }
}

const WRITE_COMMANDS = new Set([
  // Ticket state/artefactos
  'start', 'approve', 'run', 'roast', 'pause', 'resume', 'unblock', 'fail',
  'qa-validate', 'sync', 'questions', 'recover', 'scan', 'doctor',
  // Tooling/config compartido del proyecto (se serializa con el ticket activo)
  'setup', 'migrate', 'regenerate-agents', 'graphify-index', 'core', 'promote',
  'core-template', 'deploy', 'rollback', 'deploy-config', 'stash', 'base',
])
const TICKET_RE = /\b[A-Z][A-Z0-9]+-\d+\b/

// `questions` escribe solo en ask/answer/consume; `list` es lectura.
function commandArgs(commandName, argv = []) {
  const values = argv.map(String)
  return values[0] === commandName ? values.slice(1) : values
}

function commandWrites(commandName, argv = []) {
  if (!WRITE_COMMANDS.has(commandName)) return false
  const args = commandArgs(commandName, argv)
  const has = flag => args.includes(flag)
  if (commandName === 'questions') {
    const action = args.find(value => !value.startsWith('-')) ?? 'list'
    return ['ask', 'answer', 'consume'].includes(action)
  }
  if (commandName === 'base') return args[0] === 'commit'
  if (commandName === 'doctor') return has('--fix')
  if (commandName === 'setup') return !has('--check')
  if (commandName === 'migrate') return !has('--check')
  if (commandName === 'regenerate-agents') return !has('--check')
  if (commandName === 'graphify-index') return !has('--check')
  if (commandName === 'core') return args.find(value => !value.startsWith('-')) === 'relate'
  if (commandName === 'deploy') return !has('--dry-run')
  if (commandName === 'deploy-config') return !has('--list')
  if (commandName === 'stash') {
    const action = args.find(value => !value.startsWith('-')) ?? 'list'
    return ['apply', 'prune'].includes(action)
  }
  return true
}

async function resolveLeaseTicket(commandName, argv = [], cwd = process.cwd()) {
  const args = commandArgs(commandName, argv)
  const explicit = args.find(value => TICKET_RE.test(value))
  if (explicit) return explicit
  const active = await getActive(cwd).catch(() => null)
  return active?.jira_id ?? null
}

// Guard central para todo escritor del ticket: CLI, stages de `run`, agentes
// y TUI. El owner se propaga por env para que los hijos del mismo proceso
// reentren en el lease en vez de bloquearse entre sí.
export async function enforceCommandLease(commandName, argv = [], cwd = process.cwd(), {
  env = process.env,
  pid = process.pid,
} = {}) {
  if (!commandWrites(commandName, argv)) return null
  const ticket = await resolveLeaseTicket(commandName, argv, cwd)
  if (!ticket) return null

  const inheritedOwner = env.HARNESS_WRITER_OWNER
  const owner = inheritedOwner || `cli:${pid}`
  const runId = env.HARNESS_RUN_ID || newRunId(commandName)

  const project = await acquireProjectLease({ owner, runId, pid }, cwd)
  if (!project.acquired) {
    throw new Error(
      `Proyecto con writer activo (${project.lease?.owner ?? 'otra sesión'}). ` +
      'Espera a que termine o libera con `harness lease release`.'
    )
  }

  let ticketLease = null
  if (ticket) {
    const result = await acquireWriterLease(ticket, { owner, runId, pid }, cwd)
    if (!result.acquired) {
      await releaseProjectLease({ owner }, cwd).catch(() => {})
      throw new Error(
        `Ticket ${ticket} tiene un writer lease activo de ${result.lease?.owner ?? 'otra sesión'}. ` +
        'Espera a que termine o libera el lease con `harness lease release`.'
      )
    }
    ticketLease = result.lease
  }

  env.HARNESS_WRITER_OWNER = owner
  env.HARNESS_RUN_ID = runId
  if (ticket && !inheritedOwner) {
    await registerRun(ticket, {
      runId,
      role: 'command',
      command: commandName,
      owner,
      pid,
    }, cwd).catch(() => {})
  }
  return {
    ticket,
    owner,
    runId,
    lease: ticketLease,
    projectLease: project.lease,
    inherited: Boolean(inheritedOwner),
  }
}

// Para comandos que terminan normalmente (postAction). Los comandos que usan
// process.exit dejan el lease con PID muerto; el siguiente writer lo reclama
// como stale. Nunca pisa un lease ajeno.
export async function renewCommandLease({ owner, ticket = null, runId = null, ttlMs = 60 * 60 * 1000 } = {}, cwd = process.cwd()) {
  const project = await renewProjectLease({ owner, runId, ttlMs }, cwd)
  const ticketLease = ticket
    ? await renewWriterLease(ticket, { owner, runId, ttlMs }, cwd)
    : { renewed: true, lease: null }
  return { renewed: project.renewed && ticketLease.renewed, project, ticket: ticketLease }
}

export async function releaseCommandLease({ owner, ticket = null, runId = null, exitCode = 0, cwd = process.cwd() } = {}) {
  if (!owner) return { released: false }
  if (ticket && runId) {
    await finishRun(ticket, runId, {
      status: Number(exitCode) === 0 ? 'completed' : 'failed',
      exitCode,
      evidence: ['command completed'],
    }, cwd).catch(() => {})
  }
  const ticketResult = ticket
    ? await releaseWriterLease(ticket, { owner }, cwd)
    : { released: true }
  const projectResult = await releaseProjectLease({ owner }, cwd)
  return {
    released: ticketResult.released && projectResult.released,
    ticketReleased: ticketResult.released,
    projectReleased: projectResult.released,
    runFinished: Boolean(runId),
  }
}
