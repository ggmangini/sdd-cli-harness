import chalk from 'chalk'
import ora from 'ora'
import { loadConfig } from '../config/loader.js'
import { initJiraClient, getChildren } from '../jira/client.js'
import { validateTickets } from '../jira/validator.js'
import { upsertFeature } from '../state/featureList.js'
import { appendHistory } from '../state/progress.js'

export async function scanCommand(ticketId) {
  const cwd = process.cwd()
  const spinner = ora(`Scanning children of ${ticketId}...`).start()
  try {
    const { harness, mcp } = await loadConfig(cwd)
    initJiraClient(mcp)
    const children = await getChildren(ticketId)
    spinner.succeed(`Found ${children.length} child ticket(s)`)
    if (children.length === 0) { console.log(chalk.yellow('\nNo children found. Create tickets in Jira with harness:ready label first.\n')); return }
    const validations = validateTickets(children)
    const invalid = validations.filter(v => !v.valid)
    if (invalid.length > 0) {
      console.log(chalk.yellow('\n⚠ Some tickets have structural issues:\n'))
      for (const v of invalid) {
        console.log(chalk.yellow(`  ${v.id} (${v.type}):`))
        v.errors.forEach(e => console.log(chalk.yellow(`    - ${e}`)))
      }
      console.log(chalk.gray('\n  Fix these in Jira, then run harness scan again. Continuing with valid tickets...\n'))
    }
    // Solo entran hijos marcados listos (harness:ready): el resto se reporta
    // y se queda en Jira hasta que alguien los marque.
    const notReady = children.filter(c => !(c.fields.labels ?? []).includes('harness:ready'))
    for (const c of notReady) {
      console.log(chalk.gray(`  ○ Omitido ${c.key} (sin label harness:ready) — ${c.fields.summary}`))
    }
    const valid = children.filter(c =>
      !invalid.find(i => i.id === c.key) && (c.fields.labels ?? []).includes('harness:ready')
    )
    for (const child of valid) {
      await upsertFeature({
        id: child.key, name: child.fields.summary, jira_id: child.key,
        jira_status: child.fields.status.name, ticket_type: child.fields.issuetype.name,
        harness_labels: child.fields.labels ?? [], status: 'pending', discovery_done: false,
        blocked_reason: null, jira_bug_id: null, test_cases: [],
      }, cwd)
      console.log(chalk.green(`  ✓ Incorporated: ${child.key} — ${child.fields.summary}`))
    }
    await appendHistory(`harness scan: incorporated ${valid.length} children of ${ticketId}`, cwd)
    console.log(chalk.green(`\n✓ ${valid.length} ticket(s) ready. Run: harness start <TICKET-ID>\n`))
  } catch (err) { spinner.fail(err.message); process.exit(1) }
}
