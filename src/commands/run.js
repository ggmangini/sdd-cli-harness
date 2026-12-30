import { spawn } from 'child_process'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import chalk from 'chalk'
import { loadConfig } from '../config/loader.js'
import { getActive, getByJiraId } from '../state/featureList.js'
import { readTicketState } from '../state/ticketState.js'
import { initJiraClient } from '../jira/client.js'
import { missingFiles, waitForAgentFiles, timeoutMin } from '../gates/agentWait.js'
import { emitProgress, startHeartbeat } from '../runtime/progressEvents.js'
import { trackCommand } from '../runtime/ticketTimeline.js'
import { registerChild, unregisterChild } from '../utils/process.js'
import { registerRun, finishRun, newRunId } from '../runtime/supervisor.js'

const MAX_STAGES = 12 // corta-guardas: sin progreso repetido, no insistir

function harnessBin() {
  return join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'harness.js')
}

async function runStage(args, cwd, { ticketId = 'global', stage = 'stage' } = {}) {
  // --no-wait solo en approve docs/tests: el run orquesta las esperas entre
  // etapas. El merge es la decisión final y conserva sus propias flags
  // (--confirm-merge, --manual-done...) o el prompt interactivo.
  const isApprove = args[0] === 'approve'
  const isMerge = isApprove && args[1] === 'merge'
  const full = isApprove && !isMerge ? [...args, '--no-wait'] : args
  await emitProgress(cwd, {
    ticket: ticketId,
    phase: stage,
    event: 'stage.start',
    detail: full.join(' '),
  })
  const child = spawn(process.execPath, [harnessBin(), ...full], {
    cwd,
    stdio: 'inherit',
    // En POSIX el grupo permite matar a toda la descendencia del stage.
    detached: process.platform !== 'win32',
  })
  registerChild(child, { kind: 'stage', stage })
  const startedAt = Date.now()
  const runId = ticketId && ticketId !== 'global' ? newRunId('stage') : null
  const tracked = runId
    ? await registerRun(ticketId, {
        runId,
        role: 'stage',
        command: full.join(' '),
        pid: child.pid,
        owner: process.env.HARNESS_WRITER_OWNER ?? null,
      }, cwd).catch(() => null)
    : null
  const stop = startHeartbeat(cwd, {
    ticketId,
    phase: stage,
    onTick: () => console.log(chalk.gray(`  [harness] ${stage} en curso... (heartbeat)`)),
  })
  const code = await new Promise((resolve) => {
    child.on('close', (value) => {
      unregisterChild(child)
      resolve(value ?? 1)
    })
    child.on('error', () => {
      unregisterChild(child)
      resolve(1)
    })
  })
  stop()
  if (tracked?.run?.run_id) {
    await finishRun(ticketId, tracked.run.run_id, {
      status: code === 0 ? 'completed' : 'failed',
      exitCode: code,
      durationMs: Date.now() - startedAt,
      evidence: [full.join(' ')],
    }, cwd).catch(() => {})
  }
  await emitProgress(cwd, {
    ticket: ticketId,
    phase: stage,
    event: 'stage.end',
    detail: `exit ${code}`,
  })
  return code
}

// Un gate humano (matriz/diff/merge) no se autoaprueba dentro del pipeline.
// El hijo sale con 3; run se detiene y deja el comando exacto al humano.
const HUMAN_CHECKPOINT_EXIT = 3

function pendingFlagsFor(stage) {
  if (stage === 'start') return '--arch A|R|X, --arch-final A|X, --child <KEY>, --blocked-action E|S|I'
  if (stage.includes('matriz')) return '--approve-matrix'
  if (stage === 'merge') return '--manual-done --confirm-merge'
  return 'la flag que indique el checkpoint'
}

function stopAtHumanCheckpoint(code, stage, ticketId) {
  if (code !== HUMAN_CHECKPOINT_EXIT) return false
  console.log(chalk.yellow(
    `\n  ⏸ Checkpoint humano en ${stage}. El pipeline se detiene sin decidir por ti.\n` +
    `  Presenta el menú con question de OpenCode y reanuda con: ${pendingFlagsFor(stage)}\n` +
    `  Después: harness run ${ticketId}\n`
  ))
  return true
}

function withCommonFlags(args, options) {
  if (options.yes) args.push('--yes')
  if (options.nonInteractive) args.push('--non-interactive')
  return args
}

export function startArgs(ticketId, options) {
  const args = ['start', ticketId]
  const passthrough = [
    ['arch', '--arch'],
    ['archFinal', '--arch-final'],
    ['child', '--child'],
    ['blockedAction', '--blocked-action'],
    ['integrations', '--integrations'],
    ['planning', '--planning'],
    ['proposals', '--proposals'],
    ['branchSource', '--branch-source'],
  ]
  for (const [key, flag] of passthrough) {
    if (options[key] !== undefined) args.push(flag, String(options[key]))
  }
  if (options.forceSpecs) args.push('--force-specs')
  // start es una etapa de pipeline: --yes solo aporta defaults seguros
  // (integraciones/planificación). Las decisiones humanas (diff arquitectural,
  // hijo, bloqueo) siguen el camino interactivo o fallan con el checkpoint.
  args.push('--yes')
  if (options.nonInteractive) args.push('--non-interactive')
  return args
}

export function docsArgs(ticketId, options = {}) {
  // El pipeline NO aprueba la matriz por el humano: si falta aprobación,
  // `approve docs` termina en checkpoint (exit 3) y run se detiene.
  const args = ['approve', 'docs', ticketId]
  if (options.nonInteractive) args.push('--non-interactive')
  return args
}

export function testsArgs(ticketId, options) {
  // Gate 2 tampoco re-aprueba una matriz cambiada por su cuenta.
  const args = ['approve', 'tests', ticketId]
  if (options.nonInteractive) args.push('--non-interactive')
  if (options.testCommand !== undefined) args.push('--test-command', String(options.testCommand))
  if (options.trustGlobalTests) args.push('--trust-global-tests')
  if (options.full) args.push('--full')
  if (options.acceptNotRun) {
    args.push('--accept-not-run')
    if (typeof options.acceptNotRun === 'string') args.push(String(options.acceptNotRun))
  }
  if (options.headed) args.push('--headed')
  return args
}

function mergeArgs(ticketId, options) {
  const args = ['approve', 'merge', ticketId]
  withCommonFlags(args, options)
  if (options.pullFirst !== undefined) args.push('--pull-first', String(options.pullFirst))
  if (options.manualDone) args.push('--manual-done')
  if (options.promoteCore !== undefined) args.push('--promote-core', String(options.promoteCore))
  if (options.confirmMerge) args.push('--confirm-merge')
  if (options.resumeClosure) args.push('--resume-closure')
  if (options.acceptOffMap) args.push('--accept-off-map')
  if (options.proceedAnyway) args.push('--proceed-anyway')
  return args
}

// Envoltorio con hint de re-ejecución propio del run: antes de esperar,
// lanza el agente configurado (si hay runner y aún faltan archivos — las
// subetapas corren con --no-wait y solo preparan). En modo agent-led no se
// corta con un solo budget: repite ciclos como los gates.
async function waitForAgent(paths, cwd, timeoutMs, agentName, ticketId = null) {
  const { maybeSpawnAgent } = await import('../agents/runner.js')
  const spawnRes = await maybeSpawnAgent({ cwd, timeoutMs, expectFiles: paths, ticketId, role: agentName })
  // El loop decide solo (TTY/worker/budget): aquí solo hint + resultado.
  const { waitForAgentFilesLoop } = await import('../gates/agentWait.js')
  if (!await waitForAgentFilesLoop(paths, cwd, timeoutMs, agentName, { workerSpawned: spawnRes.spawned })) {
    console.log(chalk.yellow(`  Implementa y re-ejecuta: harness run\n`))
    return false
  }
  return true
}

const SPECS = (id) => [
  `progress/${id}/specs/requirements.md`,
  `progress/${id}/specs/design.md`,
  `progress/${id}/specs/tasks.md`,
]

export async function runCommand(ticketId, options = {}) {
  const cwd = process.cwd()
  const timeoutMs = timeoutMin(options) * 60 * 1000
  trackCommand('run', ticketId, cwd)

  console.log(chalk.cyan(`\n── harness run ${ticketId} (pipeline continuo) ──────\n`))

  const { mcp } = await loadConfig(cwd).catch((err) => {
    console.log(chalk.red(`\nError: ${err.message}\n`))
    process.exit(1)
  })
  initJiraClient(mcp)

  // Guard: otro feature en curso bloquea (igual que start)
  const active = await getActive(cwd)
  if (active && ['in_progress', 'discovering'].includes(active.status) && active.jira_id !== ticketId) {
    console.log(chalk.red(
      `\n✗ No se puede correr ${ticketId}: ${active.jira_id} está ${active.status}.\n` +
      `  Run: ${chalk.cyan('harness pause')} o complétalo primero.\n`
    ))
    process.exit(1)
  }

  let stages = 0
  while (stages < MAX_STAGES) {
    const feature = await getByJiraId(ticketId, cwd)
    if (feature?.status === 'done') {
      console.log(chalk.green(`\n  ${ticketId} is Done! 🎉 (pipeline completo)\n`))
      console.log(chalk.gray(
        '  Core: revisa `harness core list`; si este ticket dejó conocimiento reutilizable, ' +
        'promuévelo y enlaza con `harness core relate`.'
      ))
      return
    }

    const discMissing  = await missingFiles([`progress/${ticketId}/discovery.md`, `progress/${ticketId}/discovery.json`], cwd)
    const specsMissing = await missingFiles(SPECS(ticketId), cwd)
    const qaMissing    = await missingFiles([`progress/${ticketId}/qa_matrix.json`], cwd)
    const implMissing  = await missingFiles([`progress/${ticketId}/impl.json`], cwd)
    const revMissing   = await missingFiles([`progress/${ticketId}/review.json`], cwd)
    const ticketState  = await readTicketState(ticketId, cwd).catch(() => null)
    const testsApproved = ticketState?.gates?.tests?.status === 'approved'

    if (discMissing.length > 0) {
      // Falta discovery → start (instrucciones) y esperar al agente
      stages++
      const startCode = await runStage(startArgs(ticketId, options), cwd, { ticketId, stage: 'start' })
      if (stopAtHumanCheckpoint(startCode, 'start', ticketId)) return
      if (startCode !== 0) {
        console.log(chalk.red(`\n✗ Etapa start falló. Revísalo y re-ejecuta: harness run ${ticketId}\n`))
        process.exit(1)
      }
      if (!await waitForAgent([`progress/${ticketId}/discovery.md`, `progress/${ticketId}/discovery.json`], cwd, timeoutMs, 'discovery', ticketId)) process.exit(0)
      continue
    }

    if (specsMissing.length > 0) {
      // Discovery listo, faltan specs → start retoma (post-discovery, handoff
      // spec_author) y esperar al agente
      stages++
      const startCode = await runStage(startArgs(ticketId, options), cwd, { ticketId, stage: 'start' })
      if (stopAtHumanCheckpoint(startCode, 'start', ticketId)) return
      if (startCode !== 0) {
        console.log(chalk.red(`\n✗ Etapa start falló. Revísalo y re-ejecuta: harness run ${ticketId}\n`))
        process.exit(1)
      }
      if (!await waitForAgent(SPECS(ticketId), cwd, timeoutMs, 'spec_author', ticketId)) process.exit(0)
      continue
    }

    if (qaMissing.length > 0) {
      // Specs listos, falta QA matrix → approve docs la encarga y esperar.
      // Exit 2 = handoff escrito, no fallo.
      stages++
      const qaCode = await runStage(docsArgs(ticketId, options), cwd, { ticketId, stage: 'qa-matrix' })
      if (stopAtHumanCheckpoint(qaCode, 'aprobación de matriz QA', ticketId)) return
      if (qaCode !== 0 && qaCode !== 2) {
        console.log(chalk.red(`\n✗ Gate docs falló. Revísalo y re-ejecuta: harness run ${ticketId}\n`))
        process.exit(1)
      }
      if (!await waitForAgent([`progress/${ticketId}/qa_matrix.json`], cwd, timeoutMs, 'qa', ticketId)) process.exit(0)
      continue
    }

    if (implMissing.length > 0) {
      // Matrix lista → approve docs aprueba y espera impl. Exit 2 = handoff.
      stages++
      const docsCode = await runStage(docsArgs(ticketId, options), cwd, { ticketId, stage: 'docs' })
      if (stopAtHumanCheckpoint(docsCode, 'aprobación de matriz QA', ticketId)) return
      if (docsCode !== 0 && docsCode !== 2) {
        console.log(chalk.red(`\n✗ Gate docs falló. Revísalo y re-ejecuta: harness run ${ticketId}\n`))
        process.exit(1)
      }
      if (!await waitForAgent([`progress/${ticketId}/impl.json`], cwd, timeoutMs, 'programador', ticketId)) process.exit(0)
      // Validar output del programador antes de continuar
      const { validateAgentOutput } = await import('../gates/checkpoint.js')
      const implValidation = await validateAgentOutput('programador', ticketId, 0, cwd)
      if (!implValidation.valid) {
        console.log(chalk.red('\n✗ Output del programador inválido:'))
        for (const err of implValidation.errors) console.log(chalk.red(`  ${err}`))
        console.log(chalk.yellow('\nCorrige el output y re-ejecuta: harness run ' + ticketId + '\n'))
        process.exit(1)
      }
      continue
    }

    if (revMissing.length > 0) {
      // Impl listo → approve tests y esperar review. Exit 2 = handoff.
      stages++
      const testsCode = await runStage(testsArgs(ticketId, options), cwd, { ticketId, stage: 'tests' })
      if (stopAtHumanCheckpoint(testsCode, 're-aprobación de matriz QA', ticketId)) return
      if (testsCode !== 0 && testsCode !== 2) {
        console.log(chalk.red(`\n✗ Gate tests falló. Revísalo y re-ejecuta: harness run ${ticketId}\n`))
        process.exit(1)
      }
      if (!await waitForAgent([`progress/${ticketId}/review.json`], cwd, timeoutMs, 'reviewer', ticketId)) process.exit(0)
      continue
    }

    if (revMissing.length === 0 && !testsApproved) {
      // HC-14: review listo → ahora sí corre Gate 2 (con impacto selectivo).
      stages++
      const testsCode = await runStage(testsArgs(ticketId, options), cwd, { ticketId, stage: 'tests' })
      if (stopAtHumanCheckpoint(testsCode, 're-aprobación de matriz QA', ticketId)) return
      if (testsCode === 2) {
        // El review quedó obsoleto tras un fix: esperar uno nuevo y reintentar.
        if (!await waitForAgent([`progress/${ticketId}/review.json`], cwd, timeoutMs, 'reviewer', ticketId)) process.exit(0)
        continue
      }
      if (testsCode !== 0) {
        console.log(chalk.red(`\n✗ Gate tests falló. Revísalo y re-ejecuta: harness run ${ticketId}\n`))
        process.exit(1)
      }
      continue
    }

    // Todo generado → merge final (confirmaciones humanas adentro)
    stages++
    const code = await runStage(mergeArgs(ticketId, options), cwd, { ticketId, stage: 'merge' })
    if (stopAtHumanCheckpoint(code, 'merge', ticketId)) return
    if (code !== 0) {
      console.log(chalk.red(`\n✗ Gate merge falló. Revísalo y re-ejecuta: harness run ${ticketId}\n`))
      process.exit(1)
    }
    // El merge marca done o sale en in_progress; el loop lo detecta
  }

  console.log(chalk.yellow(`\n  Demasiadas etapas sin llegar a done — revisa el estado y re-ejecuta: harness run ${ticketId}\n`))
  process.exit(1)
}
