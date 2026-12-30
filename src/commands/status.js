import chalk from 'chalk'
import { stat } from 'fs/promises'
import { join } from 'path'
import { loadConfig } from '../config/loader.js'
import { getActive, readList } from '../state/featureList.js'
import { readTicketState, ticketPhase, pendingSteps } from '../state/ticketState.js'
import { resolveTicketContext, formatTicketBranchSummary, ticketPhaseSummary } from '../state/ticketContext.js'
import { findTicketOverlap, formatOverlapLine } from '../project/overlap.js'
import { closureMessage, closurePlan } from '../state/closure.js'
import { ping, initJiraClient } from '../jira/client.js'
import { validateAllTestCasesPassed } from '../jira/testCases.js'
import { readTelemetry, summarizeTelemetry, formatTelemetrySummary } from '../runtime/telemetryReport.js'
import { latestExecutions } from '../qa/executionLedger.js'
import { readTimelineSync, summarizeTimeline, formatTimelineSummary } from '../runtime/ticketTimeline.js'
import { summarizeRuns } from '../runtime/agentEvents.js'
import { lastProgressEvent } from '../runtime/progressEvents.js'
import { checkProfileHealth } from '../config/profile.js'
import { jsonEnvelope, jsonError, EXIT_CODES } from '../cli/json.js'
import { collectMetrics } from '../runtime/metrics.js'
import { collectQuestions } from '../state/questions.js'

const FEEDBACK_MODES_BY_STEP = {
  discovery:    ['A (IDE)', 'C (edit files)', 'D (roast)'],
  spec:         ['A (IDE)', 'B (proposals)', 'C (edit files)', 'D (roast)'],
  in_progress:  ['A (IDE)', 'B (proposals)', 'C (edit files)', 'D (roast)'],
  qa:           ['A (IDE)', 'B (proposals)', 'C (edit files)', 'D (roast)'],
  merge_review: ['A (IDE)', 'B (proposals)', 'C (edit files)'],
}

// R16.1 — detectar el agente que escribió el output más reciente
async function detectLastAgent(featureId, cwd) {
  const outputFiles = [
    { file: `${featureId}/discovery.json`,  agent: 'discovery' },
    { file: `${featureId}/specs/requirements.md`, agent: 'spec_author' },
    { file: `${featureId}/impl.json`,        agent: 'implementer/programador' },
    { file: `${featureId}/qa_matrix.json`,   agent: 'qa' },
    { file: `${featureId}/review.json`,      agent: 'reviewer' },
    { file: `${featureId}/arch_diff.md`,     agent: 'arquitecto' },
  ]
  let latest = null
  let latestTime = 0
  for (const { file, agent } of outputFiles) {
    try {
      const s = await stat(join(cwd, 'progress', file))
      if (s.mtimeMs > latestTime) {
        latestTime = s.mtimeMs
        latest = { agent, mtime: s.mtime }
      }
    } catch { /* archivo no existe */ }
  }
  return latest
}

const STARTED_STATUSES = ['discovering', 'spec_ready', 'in_progress', 'paused', 'blocked']

export async function statusCommand(options = {}) {
  const cwd = process.cwd()

  if (options.json === true) {
    try {
      const data = await buildStatusJson(cwd)
      console.log(jsonEnvelope('status', { ok: true, exit: EXIT_CODES.OK, data }))
    } catch (err) {
      console.log(jsonError('status', 'status_failed', err.message))
      process.exitCode = EXIT_CODES.FAIL
    }
    return
  }

  try {
    const { harness, mcp } = await loadConfig(cwd)
    initJiraClient(mcp)

    const active = await getActive(cwd)
    const allFeatures = await readList(cwd)
    const jiraStatus = await ping()
    const telemetry = summarizeTelemetry(await readTelemetry(cwd))

    console.log(chalk.cyan('\n── harness status ─────────────────────────────────\n'))

    const context = await resolveTicketContext({
      ticketId: active?.jira_id ?? null,
      cwd,
      command: 'status',
    })
    console.log(formatTicketBranchSummary(context))
    if (!context.branchMatches && context.feature) {
      console.log(chalk.yellow(
        '  No ejecutes comandos de ese ticket desde otra branch. ' +
        'El próximo comando intentará alinear la branch si es seguro.'
      ))
    }

    // Resumen de pausados: solo guía, sin detalle por ticket.
    const paused = allFeatures.filter(f =>
      f.status === 'paused' && f.jira_id !== (active?.status === 'paused' ? active.jira_id : null)
    )
    if (paused.length > 0) {
      console.log(chalk.cyan('\n  Pausados:'))
      for (const f of paused) {
        const phase = await ticketPhaseSummary(f, cwd).catch(() => 'sin state.json')
        console.log(chalk.gray(`    ${f.jira_id}  branch ${f.jira_id}  fase: ${phase}`))
      }
    }

    const overlaps = await findTicketOverlap(allFeatures, cwd).catch(() => [])
    if (overlaps.length > 0) {
      console.log(chalk.yellow('\n  ⚠ Posible solapamiento entre tickets:'))
      for (const overlap of overlaps) {
        console.log(chalk.yellow(`    ${formatOverlapLine(overlap)}`))
      }
    }
    console.log()

    // Started features (not pending, not done)
    const started = allFeatures.filter(f => STARTED_STATUSES.includes(f.status))

    if (!active) {
      console.log(chalk.gray('  No active feature (in_progress).'))
      if (started.length > 0) {
        console.log(chalk.cyan('\n  Started features:'))
        for (const f of started) {
          const marker = f.status === 'blocked' ? chalk.red('⊘') : chalk.gray('•')
          const reason = f.blocked_reason ? chalk.red(` — ${f.blocked_reason}`) : ''
          console.log(`  ${marker} ${chalk.bold(f.jira_id)} — ${f.name} [${colorStatus(f.status)}]${reason}`)
        }
      } else {
        console.log(chalk.gray('  No started features yet.'))
      }
      console.log(chalk.gray('\n  Run: harness list → harness start <TICKET-ID>\n'))
    } else {
      // Active feature details. `state.json` es la fuente autoritativa; la
      // proyección `feature_list.json` puede estar atrasada.
      console.log(`  Active:    ${chalk.bold(active.jira_id)} — ${active.name}`)
      const ticketState = await readTicketState(active.jira_id, cwd).catch(() => null)
      const stateStatus = ticketState?.status
      console.log(`  Status:    ${colorStatus(stateStatus ?? active.status)}` +
        chalk.gray(stateStatus ? ' (state.json)' : ' (feature_list)'))
      if (stateStatus && stateStatus !== active.status) {
        console.log(chalk.yellow(
          `  ⚠ Proyección desactualizada: feature_list=${active.status} ≠ state.json=${stateStatus}`
        ))
      }
      if (ticketState) {
        const phase = ticketPhase(ticketState)
        console.log(`  Fase:      ${chalk.cyan(phase)}`)
        const pending = pendingSteps(ticketState)
        if (pending.length > 0) {
          console.log(`  Pendiente: ${chalk.gray(pending.join(' · '))}`)
        }
        if (ticketState.gates?.merge?.merged) {
          console.log(`  Cierre:    ${chalk.gray(closureMessage(ticketState.gates.merge, { featureId: active.jira_id }))}`)
        }
        const lastEvent = await lastProgressEvent(cwd, active.jira_id).catch(() => null)
        if (lastEvent) {
          const ago = Math.max(0, Math.round((Date.now() - Date.parse(lastEvent.ts)) / 1000))
          console.log(`  Último:    ${chalk.gray(`${lastEvent.event} (${lastEvent.phase ?? '—'}) hace ${ago}s`)}`)
        }
      } else {
        console.log(`  Fase:      ${chalk.yellow('state.json ausente — corre harness doctor --fix')}`)
      }
      const questionView = await collectQuestions(active.jira_id, cwd).catch(() => ({ open: [], answered: [] }))
      if (questionView.open.length > 0) {
        console.log(chalk.yellow(`\n  Preguntas abiertas (${questionView.open.length}):`))
        for (const question of questionView.open.slice(0, 8)) {
          const where = question.artifact ? chalk.gray(` [${question.source}]`) : ''
          console.log(chalk.yellow(`    - ${question.impact ?? 'info'}: ${question.question}${where}`))
        }
      }
      if (questionView.answered.length > 0) {
        console.log(chalk.gray(`  Respuestas pendientes de consumir: ${questionView.answered.length}`))
      }
      console.log(`  Discovery: ${active.discovery_done ? chalk.green('done') : chalk.yellow('pending')}`)

      // R16.1 — último agente que escribió output
      const lastAgent = await detectLastAgent(active.jira_id, cwd)
      if (lastAgent) {
        const mins = Math.round((Date.now() - lastAgent.mtime.getTime()) / 60000)
        const ago = mins < 2 ? 'just now' : `${mins}m ago`
        console.log(`  Last agent: ${chalk.cyan(lastAgent.agent)} ${chalk.gray(`(${ago})`)}`)
      }

      if (active.blocked_reason) {
        console.log(`  Blocked:   ${chalk.red(active.blocked_reason)}`)
      }

      // Pending test cases
      try {
        const tcResult = await validateAllTestCasesPassed(active.jira_id)
        if (!tcResult.canMerge && tcResult.pending.length > 0) {
          console.log(`  Test Cases: ${chalk.red(`${tcResult.pending.length} pending`)} / ${tcResult.total} total`)
        } else if (tcResult.total > 0) {
          console.log(`  Test Cases: ${chalk.green('all passed')} (${tcResult.total})`)
        }
      } catch {
        // TC check is best-effort
      }

      // Feedback modes
      const step = detectCurrentStep(active)
      if (step) {
        const modes = FEEDBACK_MODES_BY_STEP[step] ?? []
        if (modes.length > 0) {
          console.log(`  Feedback:  ${modes.map(m => chalk.cyan(m)).join(', ')}`)
        }
      }

      // Timeline durable del ticket (progress/<ticket>/timeline.jsonl) +
      // eventos externos `agent.*` de telemetría local si existen.
      const timeline = summarizeTimeline(readTimelineSync(cwd, active.jira_id), {
        externalUntracked: telemetry.externalUntracked,
      })
      if (timeline.events > 0 || timeline.external?.untracked > 0) {
        console.log(chalk.cyan('\n  Timeline:'))
        for (const line of formatTimelineSummary(timeline)) {
          console.log(chalk.gray(`    ${line}`))
        }
      }

      // Other started features
      const others = started.filter(f => f.jira_id !== active.jira_id)
      if (others.length > 0) {
        console.log(chalk.cyan('\n  Other started features:'))
        for (const f of others) {
          const marker = f.status === 'blocked' ? chalk.red('⊘') : chalk.gray('•')
          const reason = f.blocked_reason ? chalk.red(` — ${f.blocked_reason}`) : ''
          console.log(`  ${marker} ${chalk.bold(f.jira_id)} — ${f.name} [${colorStatus(f.status)}]${reason}`)
        }
      }
    }

    if (active) {
      const latest = await latestExecutions(active.jira_id, cwd).catch(() => new Map())
      if (latest.size > 0) {
        const counts = { passed: 0, failed: 0, timeout: 0, not_run: 0, budget_exceeded: 0, other: 0 }
        for (const entry of latest.values()) {
          if (entry.status in counts) counts[entry.status]++
          else counts.other++
        }
        console.log(chalk.cyan('\n  Execution ledger:'))
        console.log(chalk.gray(
          `    ${latest.size} test(s): ${counts.passed} passed, ${counts.failed} failed, ` +
          `${counts.timeout} timeout, ${counts.not_run} not_run, ` +
          `${counts.budget_exceeded} budget_exceeded`
        ))
      }
    }

    // Telemetría de ejecución: separa cola/ejecución/modelo y actividad
    // externa explícita (con o sin lifecycle reportado).
    if (telemetry.runs > 0 || telemetry.agentEvents > 0 || telemetry.externalUntracked > 0) {
      console.log(chalk.cyan('\n  Telemetry:'))
      for (const line of formatTelemetrySummary(telemetry)) {
        console.log(chalk.gray(`    ${line}`))
      }
    }

    // Graphify: health compuesto (Chroma + Ollama + modelo + colección).
    // Un heartbeat solo no prueba que una consulta pueda ejecutarse.
    let graphifyLabel = 'no disponible'
    let graphifyOk = false
    try {
      const { graphifyHealth, formatGraphifyHealth } = await import('../graphify/health.js')
      const health = await graphifyHealth({
        config: harness,
        enabled: harness.graphify?.enabled !== false,
      })
      graphifyLabel = formatGraphifyHealth(health)
      graphifyOk = health.status === 'ready'
    } catch { /* best-effort */ }

    console.log(`\n  Jira:      ${jiraStatus.ok ? chalk.green('connected') : chalk.red('error — ' + jiraStatus.error)}`)
    console.log(`  Graphify:  ${graphifyOk ? chalk.green(graphifyLabel) : chalk.yellow(graphifyLabel)}`)
    console.log(`  Project:   ${harness.project.jira_project || chalk.gray('not set')}`)
    console.log()

  } catch (err) {
    console.log(chalk.red(`\nError: ${err.message}\n`))
    process.exit(1)
  }
}

export async function buildStatusJson(cwd = process.cwd()) {
  const { harness } = await loadConfig(cwd)
  const active = await getActive(cwd).catch(() => null)
  const ticketState = active ? await readTicketState(active.jira_id, cwd).catch(() => null) : null
  const profile = await checkProfileHealth(cwd).catch(() => null)
  const latest = active ? await latestExecutions(active.jira_id, cwd).catch(() => new Map()) : new Map()
  const counts = { passed: 0, failed: 0, timeout: 0, not_run: 0, budget_exceeded: 0 }
  for (const entry of latest.values()) {
    const key = ['passed', 'failed', 'timeout', 'not_run', 'budget_exceeded'].includes(entry.status)
      ? entry.status
      : 'not_run'
    counts[key]++
  }
  let graphify = null
  try {
    const { graphifyHealth } = await import('../graphify/health.js')
    graphify = await graphifyHealth({
      config: harness,
      enabled: harness.graphify?.enabled !== false,
    })
  } catch { /* best-effort */ }
  const metrics = await collectMetrics(cwd).catch(() => null)
  const questions = active
    ? await collectQuestions(active.jira_id, cwd).catch(() => ({ open: [], answered: [], consumed: [] }))
    : { open: [], answered: [], consumed: [] }
  const telemetry = summarizeTelemetry(await readTelemetry(cwd))
  const timeline = summarizeTimeline(
    active ? readTimelineSync(cwd, active.jira_id) : [],
    { externalUntracked: telemetry.externalUntracked }
  )
  const runs = summarizeRuns(ticketState?.runs ?? [])
  return {
    project: harness.project?.jira_project ?? null,
    active: active
      ? {
        ticket: active.jira_id,
        name: active.name,
        status: ticketState?.status ?? active.status,
        phase: ticketState ? ticketPhase(ticketState) : null,
      }
      : null,
    profile,
    graphify,
    execution: { tests: latest.size, ...counts },
    pending: ticketState ? pendingSteps(ticketState) : [],
    closure: ticketState?.gates?.merge ? closurePlan(ticketState.gates.merge) : null,
    metrics,
    timeline,
    telemetry,
    runs,
    questions: {
      open: questions.open,
      answered: questions.answered,
      consumed: questions.consumed,
      counts: {
        open: questions.open.length,
        answered: questions.answered.length,
        consumed: questions.consumed.length,
      },
    },
  }
}

function colorStatus(status) {
  const colors = {
    pending:     chalk.gray,
    discovering: chalk.magenta,
    spec_ready:  chalk.blue,
    in_progress: chalk.cyan,
    paused:      chalk.yellow,
    blocked:     chalk.red,
    done:        chalk.green,
  }
  return (colors[status] ?? chalk.white)(status)
}

function detectCurrentStep(feature) {
  if (!feature.discovery_done) return 'discovery'
  if (feature.status === 'spec_ready') return 'spec'
  if (feature.status === 'in_progress') return 'in_progress'
  if (feature.status === 'paused')      return 'in_progress'
  if (feature.status === 'blocked')     return 'in_progress'
  return null
}
