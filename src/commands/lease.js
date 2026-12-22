import chalk from 'chalk'
import { getActive, getByJiraId } from '../state/featureList.js'
import { readTicketState } from '../state/ticketState.js'
import {
  acquireWriterLease,
  releaseWriterLease,
  isProcessAlive,
  newRunId,
} from '../runtime/supervisor.js'
import {
  readProjectLease,
  acquireProjectLease,
  releaseProjectLease,
} from '../runtime/projectLease.js'

async function resolveTicket(ticketId, cwd) {
  if (ticketId) {
    const found = await getByJiraId(ticketId, cwd)
    if (!found) throw new Error(`Feature no encontrado: ${ticketId}. Revisa feature_list.json.`)
    return found.jira_id
  }
  const active = await getActive(cwd)
  if (!active) throw new Error('No active feature. Pasa --ticket <ID>.')
  return active.jira_id
}

export async function leaseAction(action = 'status', options = {}, cwd = process.cwd()) {
  const ticket = await resolveTicket(options.ticket ?? null, cwd)
  const owner = options.owner ?? `tui:${process.pid}`

  if (action === 'status') {
    const state = await readTicketState(ticket, cwd).catch(() => null)
    const lease = state?.writer_lease ?? null
    return {
      ticket,
      lease: lease ? { ...lease, pid_alive: isProcessAlive(lease.pid) } : null,
      project: await readProjectLease(cwd).catch(() => null),
    }
  }

  if (action === 'acquire') {
    const ttlMinutes = Math.max(1, Number(options.ttl ?? 60))
    const runId = options.runId ?? newRunId('lease')
    const ttlMs = ttlMinutes * 60 * 1000
    const project = await acquireProjectLease({ owner, runId, pid: process.pid, ttlMs }, cwd)
    if (!project.acquired) {
      return {
        ticket, owner, runId, acquired: false, lease: null, project: project.lease,
      }
    }
    const result = await acquireWriterLease(ticket, {
      owner,
      runId,
      pid: process.pid,
      ttlMs,
    }, cwd)
    if (!result.acquired) {
      await releaseProjectLease({ owner }, cwd).catch(() => {})
      return {
        ticket, owner, runId, acquired: false, lease: result.lease, project: null,
      }
    }
    return { ticket, owner, runId, ...result, project: project.lease }
  }

  if (action === 'release') {
    const ticketResult = await releaseWriterLease(ticket, { owner }, cwd)
    const projectResult = await releaseProjectLease({ owner }, cwd)
    return {
      ticket,
      owner,
      released: ticketResult.released && projectResult.released,
      ticketReleased: ticketResult.released,
      projectReleased: projectResult.released,
    }
  }

  throw new Error(`acción desconocida: ${action}. Usa status|acquire|release.`)
}

export async function leaseCommand(action = 'status', options = {}) {
  try {
    const result = await leaseAction(action, options, process.cwd())
    if (options.json) {
      console.log(JSON.stringify({ ok: true, command: 'lease', action, data: result }, null, 2))
      return
    }
    if (action === 'status') {
      console.log(chalk.cyan(`\n── Writer lease: ${result.ticket} ──\n`))
      if (!result.lease) {
        console.log(chalk.gray('  Ticket: sin lease.'))
      } else {
        const lease = result.lease
        console.log(`  Ticket owner: ${lease.owner}`)
        console.log(`  PID: ${lease.pid}${lease.pid_alive ? ' (vivo)' : ' (muerto/stale)'}`)
        console.log(`  Run: ${lease.run_id ?? '—'}`)
        console.log(`  Expira: ${lease.expires_at ?? '—'}`)
      }
      if (result.project) {
        console.log(`  Proyecto: ${result.project.owner} · PID ${result.project.pid}` +
          `${result.project.pid_alive ? ' (vivo)' : ' (muerto/stale)'} · expira ${result.project.expires_at ?? '—'}`)
      } else {
        console.log(chalk.gray('  Proyecto: sin lease.'))
      }
      console.log()
      return
    }
    if (action === 'acquire') {
      if (result.acquired) {
        console.log(chalk.green(`\n  Lease adquirido para ${result.ticket} por ${result.owner}.\n`))
      } else {
        const blocker = result.lease ?? result.project
        console.log(chalk.yellow(
          `\n  Lease ocupado por ${blocker?.owner ?? 'otro writer'} ` +
          `(PID ${blocker?.pid ?? '?'}).\n`
        ))
        process.exitCode = 1
      }
      return
    }
    if (action === 'release') {
      console.log(result.released
        ? chalk.green(`\n  Lease liberado para ${result.ticket}.\n`)
        : chalk.yellow(`\n  No se liberó: el lease pertenece a otro owner.\n`))
    }
  } catch (err) {
    console.log(chalk.red(`\n✗ harness lease falló: ${err.message}\n`))
    process.exit(1)
  }
}
