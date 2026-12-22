import chalk from 'chalk'
import { loadConfig } from '../config/loader.js'
import { getActive } from '../state/featureList.js'
import { writeRoast } from '../state/progress.js'
import { resolveTicketContext, evaluateTicketContext } from '../state/ticketContext.js'
import { checkoutTicketBranch, logCheckout } from '../git/branches.js'

export async function roastCommand(feedback) {
  const cwd = process.cwd()
  try {
    await loadConfig(cwd)
    const active = await getActive(cwd)
    if (!active) { console.log(chalk.red('\nNo active feature.\n')); process.exit(1) }
    const context = await resolveTicketContext({ ticketId: active.jira_id, cwd, command: 'roast' })
    const guard = evaluateTicketContext(context, { mode: 'auto' })
    if (!guard.ok) {
      console.log(chalk.red(`\n✗ ${guard.message}`))
      if (guard.hint) console.log(chalk.yellow(`  ${guard.hint}\n`))
      process.exit(1)
    }
    if (guard.warning) console.log(chalk.yellow(`  ⚠ ${guard.warning}`))
    try {
      logCheckout(await checkoutTicketBranch(active.jira_id, cwd))
    } catch (err) {
      console.log(chalk.red(`\n✗ No se pudo cambiar a la branch ${active.jira_id}: ${err.message}\n`))
      process.exit(1)
    }
    await writeRoast(active.jira_id, feedback, cwd)
    console.log(chalk.green(`\n✓ Roast written for ${active.jira_id}`))
    console.log(chalk.gray('  The agent will read this as priority context in the next cycle.\n'))
  } catch (err) { console.log(chalk.red(`\nError: ${err.message}\n`)); process.exit(1) }
}
