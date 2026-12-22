import chalk from 'chalk'
import { getByJiraId } from '../state/featureList.js'
import { resolveTicketContext, evaluateTicketContext } from '../state/ticketContext.js'
import { recoverMerge } from '../git/recover.js'

export async function recoverCommand(ticketId = null) {
  const cwd = process.cwd()
  console.log(chalk.cyan('\n── harness recover: desatascar merge ────────────────\n'))

  let featureId = ticketId
  if (!featureId) {
    const { getActive } = await import('../state/featureList.js')
    const active = await getActive(cwd).catch(() => null)
    if (!active) {
      console.log(chalk.red('\nSin feature activo. Usa: harness recover <TICKET-ID>\n'))
      process.exit(1)
    }
    featureId = active.jira_id
    console.log(chalk.gray(`  [harness] operando sobre ${featureId} (activo)`))
  } else {
    const found = await getByJiraId(featureId, cwd).catch(() => null)
    if (!found) {
      console.log(chalk.red(`\nFeature no encontrado: ${featureId}. Revisa feature_list.json.\n`))
      process.exit(1)
    }
    console.log(chalk.gray(`  [harness] operando sobre ${featureId} (explícito)`))
  }

  const context = await resolveTicketContext({ ticketId: featureId, cwd, command: 'recover' })
  const guard = evaluateTicketContext(context, { mode: 'auto' })
  if (!guard.ok) {
    console.log(chalk.red(`\n✗ ${guard.message}`))
    if (guard.hint) console.log(chalk.yellow(`  ${guard.hint}\n`))
    process.exit(1)
  }
  if (guard.warning) console.log(chalk.yellow(`  ⚠ ${guard.warning}`))

  const res = await recoverMerge(featureId, cwd, (m) => console.log(chalk.gray(m)))

  if (res.ok && res.upToDate) {
    console.log(chalk.green(`\n  ✓ ${featureId} ya está al día con ${res.base} — corre: harness approve merge\n`))
    return
  }
  if (res.ok && res.fastForward) {
    console.log(chalk.green(`\n  ✓ ${featureId} avanzado a ${res.base} (fast-forward, sin conflictos) — corre: harness approve merge\n`))
    return
  }
  if (res.ok) {
    console.log(chalk.green(`\n  ✓ Conflictos de estado fusionados: ${(res.resolved ?? []).join(', ')}`))
    console.log(chalk.green(`  ✓ Branch pusheada a origin — corre: harness approve merge\n`))
    return
  }

  if (res.reason === 'no-branch') {
    console.log(chalk.red(`\n✗ ${res.detail}\n`))
    process.exit(1)
  }
  if (res.reason === 'manual-needed') {
    console.log(chalk.yellow(`\n  ⚠ Conflictos de código fuera del alcance automático:`))
    for (const f of (res.files ?? [])) console.log(chalk.yellow(`    - ${f}`))
    if ((res.auto ?? []).length > 0) {
      console.log(chalk.gray(`    (estado auto-resolvable no tocado: ${(res.auto ?? []).join(', ')})`))
    }
    console.log(chalk.gray(`\n  Pasos:`))
    console.log(chalk.gray(`    1. git checkout ${featureId}`))
    console.log(chalk.gray(`    2. git fetch origin && git merge origin/main`))
    console.log(chalk.gray(`    3. resuelve esos archivos (código: criterio humano; feature_list.json: conserva ambas entradas; history.md: une)`))
    console.log(chalk.gray(`    4. git add <resueltos> && git commit && git push origin ${featureId}`))
    console.log(chalk.gray(`    5. harness approve merge (retoma el PR abierto)\n`))
    process.exit(1)
  }
  console.log(chalk.red(`\n✗ Recover no pudo continuar (${res.reason ?? 'desconocido'}).`))
  if (res.detail) console.log(chalk.gray(`  ${String(res.detail).slice(0, 500)}\n`))
  process.exit(1)
}
