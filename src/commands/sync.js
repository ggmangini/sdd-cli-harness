import chalk from 'chalk'
import ora from 'ora'
import { loadConfig } from '../config/loader.js'
import { initJiraClient } from '../jira/client.js'
import { compareStates, applyResolution } from '../jira/diff.js'
import { appendHistory } from '../state/progress.js'
import { askChoice, printCheckpointFromError } from '../cli/prompt.js'

export async function syncCommand(options = {}) {
  const cwd = process.cwd()
  const nonInteractive = options.nonInteractive === true
  const spinner = ora('Comparing local state with Jira...').start()
  try {
    const { harness, mcp } = await loadConfig(cwd)
    initJiraClient(mcp)
    const conflicts = await compareStates(harness, cwd)
    spinner.stop()
    if (conflicts.length === 0) { console.log(chalk.green('\n  All states are in sync.\n')); return }
    const hasConflicts = conflicts.some(c => c.conflict)
    console.log(chalk.cyan('\n── Sync Status ─────────────────────────────────────\n'))
    const header = `${'TICKET'.padEnd(12)} ${'LOCAL'.padEnd(14)} ${'JIRA'.padEnd(20)} STATUS`
    console.log(chalk.gray(header))
    console.log(chalk.gray('─'.repeat(65)))
    for (const c of conflicts) {
      const status = c.conflict ? chalk.yellow('⚠ divergencia') : chalk.green('✅ ok')
      console.log(`${c.id.padEnd(12)} ${(c.local ?? '—').padEnd(14)} ${(c.jira ?? '—').padEnd(20)} ${status}`)
    }
    console.log()
    if (!hasConflicts) { console.log(chalk.green('All synced.\n')); return }
    const conflictList = conflicts.filter(c => c.conflict)
    if (nonInteractive) {
      console.log(chalk.yellow(`\n  Modo no-interactivo: resolviendo ${conflictList.length} conflicto(s) con [J] (Jira state)\n`))
      for (const c of conflictList) {
        const { method } = await applyResolution(c.id, 'J', harness, cwd)
        if (method === 'comment_fallback') {
          console.log(chalk.yellow(`  ✓ ${c.id} resuelto con [J] — vía comentario en Jira\n`))
        } else {
          console.log(chalk.green(`  ✓ ${c.id} resuelto con [J]\n`))
        }
      }
      console.log(chalk.green('  Sync completado (Jira state aplicado a local)\n'))
      return
    }
    for (const c of conflictList) {
      console.log(chalk.yellow(`\nConflict: ${c.id} — ${c.name ?? ''}`))
      console.log(`  Local: ${chalk.cyan(c.local)}  |  Jira: ${chalk.magenta(c.jira)}`)
      const choice = await askChoice('syncConflict', {
        message: `How to resolve ${c.id}?`,
        choices: [
          { name: '[L] Use local state (update Jira)', value: 'L' },
          { name: '[J] Use Jira state (update local)', value: 'J' },
          { name: '[M] Resolve manually', value: 'M' },
        ],
        options: {},
        flag: '--non-interactive (aplica J) o resuelve L/M a mano',
        checkpoint: {
          artifact: 'feature_list.json',
          summary: `${c.id}: local "${c.local}" vs Jira "${c.jira}".`,
        },
      })
      if (choice === 'M') {
        console.log(chalk.yellow(`  Edit feature_list.json for ${c.id} locally.`))
        console.log(chalk.yellow(`  Update status field in Jira ticket ${c.id}.`))
        console.log(chalk.yellow('  Then run harness sync again.\n'))
        await appendHistory(`Sync ${c.id}: [M] manual resolution selected`, cwd)
      } else {
        const { method } = await applyResolution(c.id, choice, harness, cwd)
        if (method === 'comment_fallback') {
          console.log(chalk.yellow(`  ✓ Resolved ${c.id} with [${choice}] — vía comentario en Jira (sin slot de transición para ese estado)\n`))
        } else {
          console.log(chalk.green(`  ✓ Resolved ${c.id} with [${choice}]\n`))
        }
      }
    }
  } catch (err) {
    if (err?.name === 'InteractiveRequiredError') {
      spinner.stop()
      printCheckpointFromError(err, {
        gate: 'Sync',
        artifact: 'feature_list.json',
      })
      process.exit(3)
    }
    spinner.fail(err.message)
    process.exit(1)
  }
}
