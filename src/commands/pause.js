import chalk from 'chalk'
import { loadConfig } from '../config/loader.js'
import { getActive, getByJiraId, pauseFeature } from '../state/featureList.js'
import { appendHistory, writeCurrent, readCurrent } from '../state/progress.js'
import { resolveTicketContext, evaluateTicketContext } from '../state/ticketContext.js'
import { appendGraphifyContextToCurrent } from '../graphify/handoff.js'
import { checkoutTicketBranch, logCheckout } from '../git/branches.js'

export async function pauseCommand(ticketId = null) {
  const cwd = process.cwd()
  try {
    const { harness } = await loadConfig(cwd)
    const active = ticketId
      ? await getByJiraId(ticketId, cwd)
      : await getActive(cwd)
    if (!active || !['in_progress', 'discovering'].includes(active.status)) {
      console.log(chalk.yellow('\nNo hay feature activo (in_progress/discovering) para pausar.\n'))
      console.log(chalk.gray('  Usa: harness pause <TICKET-ID> o harness start <TICKET-ID> para empezar uno.\n'))
      return
    }
    // El snapshot captura el árbol actual: auto-checkout a la branch del ticket
    const context = await resolveTicketContext({ ticketId: active.jira_id, cwd, command: 'pause' })
    const guard = evaluateTicketContext(context, { mode: 'auto' })
    if (!guard.ok) {
      console.log(chalk.red(`\n✗ ${guard.message}`))
      if (guard.hint) console.log(chalk.yellow(`  ${guard.hint}\n`))
      process.exit(1)
    }
    if (guard.warning) console.log(chalk.yellow(`  ⚠ ${guard.warning}`))
    try {
      logCheckout(await checkoutTicketBranch(active.jira_id, cwd, null, harness.project?.base_branch))
    } catch (err) {
      console.log(chalk.red(`\n✗ No se pudo cambiar a la branch ${active.jira_id}: ${err.message}`))
      console.log(chalk.yellow('  Guarda o commitea tus cambios y re-corre: harness pause\n'))
      process.exit(1)
    }
    // R10.8 — guardar el estado exacto en current.md
    const currentContent = await readCurrent(cwd) ?? ''
    const pauseSnapshot = `\n\n---\n## [PAUSED: ${active.jira_id}]\nPaused at: ${new Date().toISOString()}\nStatus: ${active.status}\n\n${currentContent}`
    await writeCurrent(pauseSnapshot, cwd)
    await appendGraphifyContextToCurrent(active.jira_id, cwd).catch(() => false)

    await pauseFeature(active.jira_id, cwd)
    await appendHistory(`Feature ${active.jira_id} paused — state saved to progress/current.md`, cwd)
    console.log(chalk.green(`\n✓ ${active.jira_id} paused. State saved to progress/current.md`))
    console.log(chalk.gray('  Run: harness resume — to continue\n'))
  } catch (err) { console.log(chalk.red(`\nError: ${err.message}\n`)); process.exit(1) }
}
