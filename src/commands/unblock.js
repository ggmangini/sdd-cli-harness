import chalk from 'chalk'
import ora from 'ora'
import { loadConfig } from '../config/loader.js'
import { initJiraClient, addComment } from '../jira/client.js'
import { blockFeature, unblockFeature, getByJiraId } from '../state/featureList.js'
import { blockTicket, unblockTicket } from '../jira/labels.js'
import { appendHistory } from '../state/progress.js'
import { resolveTicketContext, evaluateTicketContext } from '../state/ticketContext.js'
import { retryLoop, RETRY_RESULT } from '../gates/retryLoop.js'
import { runPlaywrightTests } from '../qa/playwright.js'
import { askConfirm, MissingDecisionError, printCheckpointFromError } from '../cli/prompt.js'
import { trackCommand } from '../runtime/ticketTimeline.js'

export async function unblockCommand(featureId, options = {}) {
  const cwd = process.cwd()
  const spinner = ora(`Attempting to unblock ${featureId}...`).start()
  try {
    const { harness, mcp } = await loadConfig(cwd)
    initJiraClient(mcp)
    const feature = await getByJiraId(featureId, cwd)
    if (!feature) { spinner.fail(`Feature ${featureId} not found`); process.exit(1) }
    trackCommand('unblock', featureId, cwd)
    if (feature.status !== 'blocked' && feature.status !== 'paused') {
      spinner.fail(`Feature ${featureId} is not blocked (current: ${feature.status})`); process.exit(1)
    }
    // Volver a la branch antes de operar (igual que resume): el fix y la
    // validación deben correr sobre los archivos del ticket
    const { checkoutTicketBranch, logCheckout, restoreCurrentBranchStash } = await import('../git/branches.js')
    const context = await resolveTicketContext({ ticketId: featureId, cwd, command: 'unblock' })
    const guard = evaluateTicketContext(context, { mode: 'auto' })
    if (!guard.ok) {
      spinner.fail(guard.message)
      if (guard.hint) console.log(chalk.yellow(`  ${guard.hint}\n`))
      process.exit(1)
    }
    if (guard.warning) console.log(chalk.yellow(`  ⚠ ${guard.warning}`))
    await restoreCurrentBranchStash(cwd).catch(() => {})
    try {
      logCheckout(await checkoutTicketBranch(featureId, cwd, null, harness.project?.base_branch))
    } catch (err) {
      spinner.fail(`No se pudo cambiar a la branch ${featureId}: ${err.message}`)
      process.exit(1)
    }
    const wasBlocked = feature.status === 'blocked'
    if (!wasBlocked) {
      // Tolerante con paused: retomar y seguir (el bug ya existe); el resto
      // del flujo (fix + validación) es el mismo
      const { resumeFeature } = await import('../state/featureList.js')
      await resumeFeature(featureId, cwd)
      console.log(chalk.gray(`  [unblock] ${featureId} estaba paused — retomado a in_progress`))
    }
    spinner.succeed(wasBlocked ? 'Feature found in blocked state' : 'Feature resumed, continuing validation')

    console.log(chalk.yellow('\n→ Run your fix in the IDE, then confirm below.\n'))
    const fixed = await askConfirm('fixed', {
      message: 'Has the blocking issue been resolved?',
      options,
      flag: '--fixed (tras el menú de OpenCode)',
      promptDefault: false,
      checkpoint: {
        artifact: `progress/${featureId}/`,
        summary: `Confirmar que el bloqueo de ${featureId} ya se resolvió.`,
      },
    })
    if (!fixed) { console.log(chalk.yellow('\nResolve the issue first, then run harness unblock again.\n')); return }

    // Unblock localmente y en Jira (solo si venía blocked; desde paused ya
    // está en in_progress por el resume tolerante)
    if (wasBlocked) {
      await unblockFeature(featureId, cwd)
      await unblockTicket(featureId, 'Issue resolved — running validation tests', cwd)
    }

    // R10.6 — re-ejecutar tests para validar que el unblock es real
    const hasPlaywright = await (async () => {
      const { pathExists } = (await import('fs-extra')).default
      const { join } = await import('path')
      return pathExists(join(cwd, 'progress', featureId, 'playwright'))
    })()

    if (hasPlaywright) {
      console.log(chalk.cyan('\n→ Running validation tests to confirm fix...\n'))

      const loopResult = await retryLoop(async () => {
        const pw = await runPlaywrightTests(featureId, { headless: true }, cwd)
        // Mismo criterio que Gate 2: exitCode ≠ 0 también es fallo, aunque el
        // parser no haya podido contar specs.
        const pwFailed = (pw.failed ?? 0) > 0 || (pw.exitCode ?? 0) !== 0
        const count = Math.max(pw.failed ?? 0, 1)
        return {
          passed: pwFailed ? 0 : 1,
          failed: pwFailed ? count : 0,
          errors: pwFailed ? [`Playwright: ${count} test(s) fallaron` + (pw.error ? ` (${pw.error})` : '')] : [],
          exitCode: pwFailed ? 1 : 0,
        }
      }, featureId, cwd, {
        interactive: process.stdin.isTTY === true && process.env.HARNESS_NONINTERACTIVE !== '1',
        workerSpawned: false,
      })

      if (loopResult.result === RETRY_RESULT.INFRA_BLOCKED) {
        console.log(chalk.yellow('\n  Bloqueo de entorno/herramienta. No se marca como fix fallido.\n'))
        return
      }

      if (loopResult.result === RETRY_RESULT.WAITING_FOR_AGENT) {
        console.log(chalk.yellow(`\n  Corrige los tests y re-corre: harness unblock ${featureId}\n`))
        return
      }

      if (loopResult.result === RETRY_RESULT.MAX_REACHED) {
        // R10.6 — si el agente falla de nuevo, mantener blocked y actualizar comentario
        await blockFeature(featureId, 'Validation tests failed after unblock attempt', feature.jira_bug_id, cwd)
        await blockTicket(featureId, 'Validation tests failed after unblock attempt')
        const attemptNum = (loopResult.attempts ?? 5)
        await addComment(featureId,
          `[harness:blocked] Intento de desbloqueo fallido.\n` +
          `Los tests volvieron a fallar después de ${attemptNum} intentos.\n` +
          `Revisa el stack trace en progress/current.md e intenta nuevamente.`
        )
        console.log(chalk.red(`\n✗ ${featureId} sigue bloqueado — los tests fallaron de nuevo.`))
        console.log(chalk.gray('  Comentario de nuevo intento añadido en Jira.\n'))
        return
      }
    }

    await appendHistory(`Feature ${featureId} unblocked and validated`, cwd)
    console.log(chalk.green(`\n✓ ${featureId} unblocked and back to in_progress\n`))
  } catch (err) {
    if (err?.name === 'InteractiveRequiredError') {
      spinner.stop()
      printCheckpointFromError(err, {
        gate: 'Unblock',
        artifact: `progress/${featureId}/`,
      })
      process.exit(3)
    }
    spinner.fail(err.message)
    if (err?.name === 'MissingDecisionError') {
      console.log(chalk.yellow('  Confirma el bloqueo con --non-interactive --fixed.\n'))
    }
    process.exit(1)
  }
}
