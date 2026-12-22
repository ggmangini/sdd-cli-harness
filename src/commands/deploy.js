import chalk from 'chalk'
import { loadMcpConfig } from '../config/loader.js'
import { initJiraClient, addComment } from '../jira/client.js'
import { deployAll } from '../deploy/index.js'
import { restoreCurrentBranchStash } from '../git/branches.js'

export async function deployCommand(options) {
  const cwd = process.cwd()
  const env = options.env ?? 'prod'
  console.log(chalk.cyan(`\n── harness deploy [${env}] ──────────────────────────\n`))

  // Si el CLI stasheó trabajo de ESTA rama (típico: main antes de un checkout
  // a un ticket) se recupera antes de leer la config: así deploy.targets no
  // desaparece aunque haya quedado dentro de un stash.
  const restored = await restoreCurrentBranchStash(cwd).catch(() => null)
  if (restored?.restored) console.log(chalk.gray('  [git] trabajo pendiente de esta rama restaurado desde stash\n'))

  // Deploy no exige Jira: el comentario final es best-effort
  let mcp = {}
  try {
    mcp = await loadMcpConfig(cwd)
    initJiraClient(mcp)
  } catch {
    console.log(chalk.yellow('  Sin mcp.config.json/Jira: deploy sin comentario en Jira\n'))
  }

  const results = await deployAll(env, options.target, cwd, { dryRun: options.dryRun, verbose: options.verbose, offline: options.offline })
  const allOk   = results.every(r => r.status === 'ok')

  console.log()
  results.forEach(r => {
    const icon = r.status === 'ok' ? chalk.green('✓') : chalk.red('✗')
    console.log(`  ${icon} ${r.name}: ${r.status}${r.error ? ' — ' + r.error : ''}`)
    if (r.warning) console.log(chalk.yellow(`      ! ${r.warning}`))
  })

  if (allOk) {
    console.log(chalk.green(options.dryRun ? '\n✓ Dry-run OK (sin cambios)\n' : '\n✓ Deploy completado\n'))
    // Solo con --ticket explícito: nada de auto-detect del activo (era falso positivo)
    if (!options.dryRun && options.ticket) {
      try {
        await addComment(options.ticket, `[harness] Deploy completado en ${env}`)
      } catch {}
    }
  } else {
    console.log(chalk.red(`\n✗ ${options.dryRun ? 'Preflight falló (no se desplegó nada)' : 'Algunos targets fallaron'}\n`))
    // exitCode en vez de process.exit: en Windows/Node 25 el exit abrupto con
    // sockets de undici/SSH abiertos dispara
    // "Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), async.c:76".
    process.exitCode = 1
  }
}
