import chalk from 'chalk'
import { loadConfig } from '../config/loader.js'
import { readList, resumeFeature } from '../state/featureList.js'
import { appendHistory, readCurrent, writeCurrent, SESSION_BEHAVIOR } from '../state/progress.js'
import { readTicketState, ticketPhase, pendingSteps } from '../state/ticketState.js'
import { resolveTicketContext, evaluateTicketContext, formatTicketBranchSummary } from '../state/ticketContext.js'
import { findTicketOverlap, overlapsForTicket, formatOverlapLine } from '../project/overlap.js'
import { appendGraphifyContextToCurrent } from '../graphify/handoff.js'
import { checkoutTicketBranch, logCheckout, restoreCurrentBranchStash } from '../git/branches.js'
import { askChoice, MissingDecisionError, printCheckpointFromError } from '../cli/prompt.js'

// Handoff mínimo para retomar: reemplaza el snapshot de otro ticket que pudo
// quedar en progress/current.md (p. ej. B pausado antes de volver a A).
export function buildResumeHandoff(feature, state = null) {
  const id = feature?.jira_id ?? feature?.id ?? 'ticket'
  const name = feature?.name ?? id
  const phase = state ? ticketPhase(state) : 'resume'
  const pending = state ? pendingSteps(state) : []
  return SESSION_BEHAVIOR +
    `# Current Task: Resume ${name}\n\n` +
    `**Ticket:** ${id}\n` +
    `**Status:** in_progress\n` +
    `**Fase:** ${phase}\n` +
    (pending.length > 0 ? `**Pendiente:** ${pending.join(' → ')}\n` : '') +
    `\nLee \`progress/${id}/state.json\` y los artefactos de \`progress/${id}/\` antes de continuar.\n`
}

export async function resumeCommand(ticketId = null, options = {}) {
  const cwd = process.cwd()
  try {
    const { harness } = await loadConfig(cwd)
    const features = await readList(cwd)
    const paused = features.filter(f => f.status === 'paused')
    if (paused.length === 0) { console.log(chalk.yellow('\nNo paused features.\n')); return }
    let toResume
    if (ticketId) {
      toResume = paused.find(f => f.jira_id === ticketId)
      if (!toResume) {
        console.log(chalk.red(`\nFeature ${ticketId} no está paused.\n`))
        process.exit(1)
      }
    } else if (paused.length === 1) {
      toResume = paused[0]
    } else {
      const choice = await askChoice('resumeTicket', {
        message: 'Which feature to resume?',
        choices: paused.map(f => ({ name: `${f.jira_id} — ${f.name}`, value: f.jira_id })),
        options,
        flag: 'el TICKET-ID (`harness resume <TICKET-ID>`)',
        checkpoint: {
          artifact: 'feature_list.json',
          summary: `${paused.length} ticket(s) en pausa.`,
        },
      })
      toResume = paused.find(f => f.jira_id === choice)
    }
    // Volver a la branch del ticket ANTES de transicionar: sin esto retomabas
    // el estado pero seguías parado en otra branch, contaminándola.
    // checkoutTicketBranch restaura el trabajo pendiente de la rama destino.
    try {
      const overlaps = overlapsForTicket(await findTicketOverlap(features, cwd), toResume.jira_id)
      if (overlaps.length > 0) {
        console.log(chalk.yellow('  ⚠ Posible solapamiento con otros tickets (no bloquea):'))
        for (const overlap of overlaps) {
          console.log(chalk.yellow(`    ${formatOverlapLine(overlap)}`))
        }
      }
    } catch { /* best-effort */ }

    const context = await resolveTicketContext({ ticketId: toResume.jira_id, cwd, command: 'resume' })
    console.log(formatTicketBranchSummary(context, { ticketLabel: 'Ticket a reanudar' }))
    const guard = evaluateTicketContext(context, { mode: 'auto' })
    if (!guard.ok) {
      console.log(chalk.red(`\n✗ ${guard.message}`))
      if (guard.hint) console.log(chalk.yellow(`  ${guard.hint}\n`))
      process.exit(1)
    }
    if (guard.warning) console.log(chalk.yellow(`  ⚠ ${guard.warning}`))
    await restoreCurrentBranchStash(cwd).catch(() => {})
    try {
      logCheckout(await checkoutTicketBranch(toResume.jira_id, cwd, null, harness.project?.base_branch))
    } catch (err) {
      console.log(chalk.red(`\n✗ No se pudo cambiar a la branch ${toResume.jira_id}: ${err.message}`))
      console.log(chalk.yellow('  Guarda o commitea tus cambios y re-corre: harness resume (el feature sigue paused)\n'))
      process.exit(1)
    }
    await resumeFeature(toResume.jira_id, cwd)
    // No dejar el snapshot de otro ticket en current.md: los agentes leen ese
    // archivo como tarea activa. Se reconstruye el handoff del ticket retomado
    // desde state.json, no desde el current.md viejo.
    const state = await readTicketState(toResume.jira_id, cwd).catch(() => null)
    await writeCurrent(buildResumeHandoff(toResume, state), cwd)
    await appendGraphifyContextToCurrent(toResume.jira_id, cwd).catch(() => false)
    const current = await readCurrent(cwd)
    await appendHistory(`Feature ${toResume.jira_id} resumed en branch ${toResume.jira_id}`, cwd)
    console.log(chalk.green(`\n✓ ${toResume.jira_id} resumed en branch ${toResume.jira_id}\n`))
    if (current) { console.log(chalk.gray('Last state:\n')); console.log(chalk.gray(current.slice(0, 300))) }
    console.log()
  } catch (err) {
    if (err?.name === 'InteractiveRequiredError') {
      printCheckpointFromError(err, { gate: 'Resume', artifact: 'feature_list.json' })
      process.exit(3)
    }
    console.log(chalk.red(`\nError: ${err.message}\n`))
    if (err?.name === 'MissingDecisionError') {
      console.log(chalk.yellow('  Indica el ticket: harness resume <TICKET-ID>\n'))
    }
    process.exit(1)
  }
}
