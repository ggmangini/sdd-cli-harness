import chalk from 'chalk'
import ora from 'ora'
import { loadConfig } from '../config/loader.js'
import { initJiraClient, search } from '../jira/client.js'
import { buildJQL } from '../jira/diff.js'
import { readList } from '../state/featureList.js'

export async function listCommand(options) {
  const cwd = process.cwd()
  const spinner = ora('Fetching tickets from Jira...').start()
  try {
    const { harness, mcp } = await loadConfig(cwd)
    initJiraClient(mcp)
    const jql = buildJQL(harness, options.all ?? false)
    const tickets = await search(jql)
    const localFeatures = await readList(cwd)
    spinner.succeed(`Found ${tickets.length} actionable ticket(s)`)
    if (tickets.length === 0) {
      console.log(chalk.gray('\n  No tickets found with harness:ready label assigned to you.'))
      console.log(chalk.gray('  Use --all to see all project tickets.\n'))
      return
    }
    console.log()
    const header = `${'ID'.padEnd(12)} ${'TYPE'.padEnd(14)} ${'STATUS'.padEnd(16)} ${'LOCAL'.padEnd(14)} TITLE`
    console.log(chalk.gray(header))
    console.log(chalk.gray('─'.repeat(90)))
    for (const t of tickets) {
      const local = localFeatures.find(f => f.jira_id === t.key)
      const localStatus = local?.status ?? '—'
      const harnessLabels = (t.fields.labels ?? []).filter(l => l.startsWith('harness:') && l !== 'harness:ready')
      const labelStr = harnessLabels.length ? chalk.gray(` [${harnessLabels.join(',')}]`) : ''
      console.log(
        `${chalk.cyan(t.key.padEnd(12))} ` +
        `${(t.fields.issuetype.name).padEnd(14)} ` +
        `${(t.fields.status.name).padEnd(16)} ` +
        `${localStatus.padEnd(14)} ` +
        `${t.fields.summary.slice(0, 50)}${labelStr}`
      )
    }
    console.log()
  } catch (err) {
    spinner.fail(err.message)
    process.exit(1)
  }
}
