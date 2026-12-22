import chalk from 'chalk'
import { loadMcpConfig } from '../config/loader.js'
import { initJiraClient, addComment } from '../jira/client.js'
import { rollbackAll } from '../deploy/index.js'

export async function rollbackCommand(tag, options) {
  const cwd = process.cwd()
  console.log(chalk.yellow(`\n── harness rollback ${tag} ──────────────────────────\n`))

  try { initJiraClient(await loadMcpConfig(cwd)) } catch {}

  const results = await rollbackAll(tag, options.target, cwd, { verbose: options.verbose })
  const failed = results.filter(r => r.status === 'error')
  const skipped = results.filter(r => r.status === 'skipped')
  const ok = results.filter(r => r.status === 'ok')

  // Solo auditoría real y explícita: comentar únicamente con --ticket
  if (ok.length > 0 && options.ticket) {
    try {
      await addComment(options.ticket, `[harness] Rollback a ${tag} ejecutado`).catch(() => {})
    } catch {}
  }
  if (failed.length > 0) {
    console.log(chalk.red(`\n✗ Rollback a ${tag} con ${failed.length} fallo(s):`))
    for (const f of failed) console.log(chalk.red(`    - ${f.name}: ${f.error}`))
    console.log(chalk.yellow('  Revisa los targets fallidos y re-corre.\n'))
    // exitCode (no process.exit): evita el assert de libuv con handles abiertos
    process.exitCode = 1
    return
  }
  if (skipped.length > 0 && skipped.length === results.length) {
    console.log(chalk.yellow(`\n⚠ Rollback a ${tag} sin efecto:`))
    for (const s of skipped) console.log(chalk.yellow(`    - ${s.name}: ${s.error}`))
    console.log()
    process.exitCode = 1
    return
  }
  console.log(chalk.green(`\n✓ Rollback a ${tag} completado\n`))
}
