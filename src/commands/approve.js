import chalk from 'chalk'
import ora from 'ora'
import simpleGit from 'simple-git'
import { createHash } from 'node:crypto'
import { join } from 'path'
import { readFile, writeFile } from 'fs/promises'
import fsExtra from 'fs-extra'
const { pathExists } = fsExtra
import { loadConfig } from '../config/loader.js'
import { appendGraphifyContextToCurrent } from '../graphify/handoff.js'
import { getActive, transition, getByJiraId, readList } from '../state/featureList.js'
import { initJiraClient, getTicket } from '../jira/client.js'
import { transition as jiraTransition } from '../jira/transitions.js'
import { checkDocsGate, checkTestsGate, checkMergeGate, displayGateFailure, displayGateSuccess, validateAgentOutput } from '../gates/checkpoint.js'
import { validateQaMatrix } from '../qa/artifactValidator.js'
import { matrixBudgetIssues } from '../qa/matrixBudget.js'
import { matrixDelta, formatMatrixDelta } from '../qa/matrixDelta.js'
import { blockingFindings, riskFindings, limitations } from '../qa/reviewFindings.js'
import { coverageSummary, inferCheckType } from '../qa/coverage.js'
import { probePlanIssues } from '../qa/probePlan.js'
import { syncQaMatrixMarkdown } from '../qa/matrixMarkdown.js'
import { checkPlaywrightSuite, validatePlaywrightTestMatch } from '../qa/playwrightSuite.js'
import { reviewScopeHash, reviewScopeEntries } from '../qa/reviewScope.js'
import { implReviewHash, writeReviewSnapshot, readReviewSnapshot } from '../review/snapshot.js'
import { latestExecutions, executionReusable, appendExecution, isReuseEligible, newGateRunId } from '../qa/executionLedger.js'
import { codeHashForTicket } from '../qa/codeHash.js'
import { summarizeExecutionStatuses, summarizeDeclaredTests, formatStatusSummary } from '../qa/executionSummary.js'
import { formatGateRuns } from '../qa/gateEvidence.js'
import { runQualityChecks, formatQualityChecks, mapQualityChecks } from '../qa/qualityChecks.js'
import { withResourceLock, matrixHasExclusive } from '../qa/resourceLock.js'
import { parseTestResults } from '../qa/testResults.js'
import { testCheckCommands, testCheckEntries, hasMatrixCheck, checkCommandKey, estimateMatrixCost, formatMatrixCost } from '../qa/matrixChecks.js'
import { changedFilesForImpact } from '../qa/impact.js'
import { retryNamesForChanged } from '../qa/retryScope.js'
import { changedPathsForTicket } from '../git/changedFiles.js'
import { retryLoop, RETRY_RESULT } from '../gates/retryLoop.js'
import { parseRunnerCommand } from '../qa/executionPlan.js'
import { resolveQaReusePolicy } from '../qa/reusePolicy.js'
import { trackCommand, finishActiveTimelines, markLastCommandOutcome } from '../runtime/ticketTimeline.js'
import {
  captureClosureSnapshot,
  restoreClosureSnapshot,
  diffClosureStates,
  readClosureJournal,
  writeClosureJournal,
  clearClosureJournal,
  applyClosureResume,
} from '../state/closureJournal.js'
import { localDate } from '../utils/date.js'
import { checkNewIntegrations } from '../integrations/detector.js'
import { readDiscoverySummary } from '../discovery/validator.js'
import { runPlaywrightTests, buildPlaywrightArgs, buildPlaywrightGrep } from '../qa/playwright.js'
import { loadProjectTestCommand, isPlaywrightTestCommand } from '../qa/testCommand.js'
import { detectRunner, resolveRunner } from '../qa/runnerDetect.js'
import { readProfile } from '../config/profile.js'
import { testWorkflow, activateWorkflowPermanently } from '../qa/n8n.js'
import { initGitHubClient, createPR, mergePR, buildPRBody, findPRByHead, findMergedPR, tagExists } from '../github/client.js'
import { appendHistory, readOutput, writeCurrent, writeOutput, SESSION_BEHAVIOR, syncImplFilesModified } from '../state/progress.js'
import { resolveDefectsBefore, resolveDefectsByKind, resolveInstrumentSuspects } from '../state/defects.js'
import { readMergeState, writeMergeState } from '../state/mergeState.js'
import { resolveTicketContext, evaluateTicketContext, formatTicketBranchSummary } from '../state/ticketContext.js'
import { findTicketOverlap, overlapsForTicket, formatOverlapLine } from '../project/overlap.js'
import { closurePlan, closureMessage, applyRemoteMerge } from '../state/closure.js'
import { reconcileClosureState, ensureOriginBase } from '../git/mergeDetection.js'
import { resolveMergeMode } from '../git/mergePolicy.js'
import {
  ensureTicketState,
  readTicketState,
  updateTicketState,
  recordGateApproval,
  recordGateFailure,
  recordCheckResult,
  markTicketDone,
  ticketPhase,
  hashFile,
  setGate,
  setTicketStatus,
} from '../state/ticketState.js'
import {
  loadProjectBoundary,
  gitIgnoredPaths,
} from '../project/scope.js'
import {
  isExcluded,
  computeScopedPaths,
  partitionDirty,
  summarizeCommitPlan,
  verifyCommitPaths,
  orphanTaskDocs,
} from './mergeScope.js'
import { declaredDocPaths, readTasksText } from '../state/docScope.js'
import { retryTransient } from '../utils/retry.js'
import {
  readVersion,
  bumpVersion,
  setVersion,
  planBump,
} from '../release/versioning.js'
import { normalizeVersionDecisions, versionChangeIssues } from '../project/versioning.js'
import { verifyExistingTag } from '../release/tag.js'
import { updateTestCaseStatus, getLinkedTestCases, markAutomatedValidated, selectPassedAutomated } from '../jira/testCases.js'
import {
  reconcileTestCases,
  applyReconciliation,
  matrixHash,
  readMatrixApproval,
  writeMatrixApproval,
  resolveMatrixApproval,
} from '../jira/reconcile.js'
import {
  askConfirm,
  askInput,
  hasDecision,
  hasInteractiveTTY,
  isNonInteractive,
  printCheckpointFromError,
  printPendingCheckpoint,
} from '../cli/prompt.js'
import { waitForAgentFilesLoop, timeoutMin } from '../gates/agentWait.js'
import { checkoutTicketBranch, logCheckout, restoreCurrentBranchStash, resolveBaseBranch, preflightMergeClosure } from '../git/branches.js'
import { maybeSpawnAgent } from '../agents/runner.js'

function matrixCounts(qaJson) {
  const matrix = qaJson ?? {}
  const automated = matrix.automated_tests ?? []
  const manual = matrix.manual_tests ?? []
  const checks = [...automated, ...manual]
    .reduce((total, test) => total + testCheckCommands(test).length, 0)
  const types = {}
  const granularity = {}
  for (const [tests, isManual] of [[automated, false], [manual, true]]) {
    for (const test of tests) {
      const type = inferCheckType(test, { manual: isManual })
      types[type] = (types[type] ?? 0) + 1
      for (const label of test?.granularity ?? []) {
        const key = String(label ?? '').trim()
        if (key) granularity[key] = (granularity[key] ?? 0) + 1
      }
    }
  }
  return {
    automated: automated.length,
    manual: manual.length,
    total: automated.length + manual.length,
    checks,
    types,
    granularity,
  }
}

// CLI-7: con 0 tests manuales no hay checkpoint humano que pedir.
export function needsManualDoneConfirmation(qaJson) {
  if (!qaJson) return true
  return matrixCounts(qaJson).manual > 0
}

function formatDistribution(values = {}) {
  return Object.entries(values)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, count]) => `${count} ${name}`)
    .join(', ')
}

function matrixSummary(qaJson, plan) {
  const counts = matrixCounts(qaJson)
  const tcSummary = plan
    ? ` | TCs: ${plan.create.length} crear, ${plan.update.length} actualizar, ${plan.retire.length} retirar`
    : ''
  const types = formatDistribution(counts.types)
  return `${counts.total} tests (${counts.automated} auto + ${counts.manual} manual) | ${counts.checks} check(s)` +
    (types ? ` | ${types}` : '') + tcSummary
}

function tcPlanSummary(plan) {
  return `TCs: ${plan.create.length} crear, ${plan.update.length} actualizar, ${plan.retire.length} retirar`
}

export function printQaCheckpointSummary({ featureId, qaJson, plan, title = 'QA Matrix', history = null, execution = null }) {
  const counts = matrixCounts(qaJson)
  const autoLabel = counts.automated === 1 ? 'automático' : 'automáticos'
  const manualLabel = counts.manual === 1 ? 'manual' : 'manuales'
  console.log(chalk.cyan(`\n── ${title} ──\n`))
  console.log(`  Tests: ${counts.total} (${counts.automated} ${autoLabel} + ${counts.manual} ${manualLabel})`)
  console.log(`  Checks: ${counts.checks}`)
  const types = formatDistribution(counts.types)
  if (types) console.log(`  Tipos: ${types}`)
  const granularity = formatDistribution(counts.granularity)
  if (granularity) console.log(`  Granularidad: ${granularity}`)
  if (history) {
    const cost = estimateMatrixCost(qaJson, { history, execution })
    if (cost.checks > 0) {
      console.log(`  Costo estimado: ${formatMatrixCost(cost)} (p95 histórico; no inventa sin historial)`)
    }
  }
  if (plan) console.log(`  ${tcPlanSummary(plan)}`)
  console.log(`  Artefacto: progress/${featureId}/qa_matrix.md`)
  console.log('  Detalle en el artefacto; no se imprime en el chat.\n')
}

export async function approveCommand(gate, options = {}, ticketId = null) {
  const validGates = ['docs', 'tests', 'merge']
  if (!validGates.includes(gate)) {
    console.log(chalk.red(`\nUnknown gate: "${gate}". Valid gates: ${validGates.join(', ')}\n`))
    process.exit(1)
  }

  const cwd = process.cwd()
  const { harness, mcp } = await loadConfig(cwd)
  initJiraClient(mcp)
  // El checkpoint muestra un costo estimado con p95 histórico real. Sin
  // historial lo dice; no inventa números.
  const { readDurationHistory } = await import('../qa/budget.js')
  const durationHistory = await readDurationHistory(cwd).catch(() => ({}))

  // Ticket explícito (determinista, apto agentes sin TTY) o activo implícito.
  // Sin ID y con varios candidatos, getActive toma el más reciente: se anuncia
  // siempre para que un gate jamás corra sobre el ticket equivocado en silencio.
  let featureId
  if (ticketId) {
    const found = await getByJiraId(ticketId, cwd)
    if (!found) {
      console.log(chalk.red(`\nFeature no encontrado: ${ticketId}. Revisa feature_list.json.\n`))
      process.exit(1)
    }
    featureId = found.jira_id
    console.log(chalk.gray(`  [harness] operando sobre ${featureId} (explícito)`))
  } else {
    const active = await getActive(cwd)
    if (!active) {
      console.log(chalk.red('\nNo active feature. Run: harness start <TICKET-ID>\n'))
      process.exit(1)
    }
    featureId = active.jira_id
    const rivals = (await readList(cwd)).filter(f => f.status === active.status && f.jira_id !== featureId)
    console.log(chalk.gray(`  [harness] operando sobre ${featureId} (más reciente en ${active.status})`))
    if (rivals.length > 0) {
      console.log(chalk.yellow(`  ⚠ Hay ${rivals.length + 1} en '${active.status}': ${[featureId, ...rivals.map(f => f.jira_id)].join(', ')}`))
      console.log(chalk.yellow(`    Para otro ticket: harness approve ${gate} <TICKET-ID>\n`))
    }
  }

  // Cierre post-merge transaccional (CLI-01/CLI-06): si hay un cierre en
  // curso/journal, capturar snapshot previo y rehidratar resume. Para un merge
  // fresco el snapshot se toma después del checkout de branch (para no
  // capturar el árbol de otra branch).
  let closureSnapshot = null
  let closureJournalState = null
  if (gate === 'merge') {
    closureJournalState = await readClosureJournal(cwd, featureId)
    const earlyMerge = await readMergeState(featureId, cwd).catch(() => null)
    const earlyClosing = options.resumeClosure === true ||
      closureJournalState?.phase === 'failed' ||
      closurePlan(earlyMerge).merged
    if (earlyClosing) closureSnapshot = await captureClosureSnapshot(cwd, featureId)
    if (closureJournalState?.phase === 'failed' && closureJournalState?.resume) {
      await applyClosureResume(cwd, closureJournalState)
    }
  }

  // P2: solapamiento advisory. Se muestra antes del checkpoint de merge, pero
  // no añade un bloqueo nuevo.
  try {
    const overlaps = overlapsForTicket(await findTicketOverlap(await readList(cwd), cwd), featureId)
    if (overlaps.length > 0) {
      console.log(chalk.yellow('  ⚠ Posible solapamiento con otros tickets (no bloquea):'))
      for (const overlap of overlaps) {
        console.log(chalk.yellow(`    ${formatOverlapLine(overlap)}`))
      }
    }
  } catch { /* best-effort */ }

  // Estado durable: todo gate opera sobre progress/<ticket>/state.json.
  await ensureTicketState(featureId, { cwd }).catch(() => {})

  // Todos los gates operan en la branch del ticket: auto-checkout como
  // resume/unblock. Excepción: un cierre ya mergeado no debe recrear la branch
  // ni commitear bookkeeping en ella; el cierre hace checkout de la base.
  const mergeStateForCheckout = gate === 'merge'
    ? await readMergeState(featureId, cwd).catch(() => null)
    : null
  let closureAlreadyMerged = gate === 'merge' &&
    (options.resumeClosure === true || closurePlan(mergeStateForCheckout).merged)
  // Sin estado local (clon nuevo/limpieza), detectar el merge remoto ANTES de
  // recrear la branch del ticket. Así el cierre no depende de la memoria local.
  if (gate === 'merge' && !closureAlreadyMerged) {
    try {
      const githubReady = Boolean(mcp.github?.token && harness.project?.github_repo)
      if (githubReady) {
        const [owner, repo] = harness.project.github_repo.split('/')
        initGitHubClient(mcp.github.token, owner, repo)
      }
      // A-21: refrescar origin/<base> antes de decidir. Sin esto, un merge
      // reciente queda invisible y el cierre se bloquea por un falso negativo.
      await ensureOriginBase(cwd, harness.project?.base_branch)
      const remote = await reconcileClosureState(featureId, mergeStateForCheckout ?? {}, cwd, {
        findMergedPR: githubReady ? findMergedPR : null,
        baseBranch: harness.project?.base_branch,
      })
      if (remote.merged) {
        if (!closureSnapshot) closureSnapshot = await captureClosureSnapshot(cwd, featureId)
        await writeMergeState(featureId, {
          merged: true,
          pr: remote.pr,
          closure_pending: true,
          reconciled_from: remote.source,
        }, cwd).catch(() => {})
        closureAlreadyMerged = true
        console.log(chalk.cyan(
          `  [cierre] ${featureId} ya estaba mergeado (${remote.source}) — no se recrea la branch.`
        ))
      }
    } catch { /* sin red: approveMerge reconcilia después */ }
  }
  if (closureAlreadyMerged) {
    console.log(chalk.gray('  [git] cierre ya mergeado — sin auto-checkout de la branch del ticket'))
  } else {
    const context = await resolveTicketContext({ ticketId: featureId, cwd, command: `approve ${gate}` })
    console.log(formatTicketBranchSummary(context, { ticketLabel: `Ticket del gate ${gate}` }))
    const guard = evaluateTicketContext(context, { mode: 'auto' })
    if (!guard.ok) {
      console.log(chalk.red(`\n✗ ${guard.message}`))
      if (guard.hint) console.log(chalk.yellow(`  ${guard.hint}\n`))
      process.exit(1)
    }
    if (gate === 'merge' && context.feature?.status === 'paused') {
      console.log(chalk.red(`\n✗ ${featureId} está paused. Ejecuta harness resume ${featureId} antes de approve merge.\n`))
      process.exit(1)
    }
    if (guard.warning) console.log(chalk.yellow(`  ⚠ ${guard.warning}`))
    await restoreCurrentBranchStash(cwd).catch(() => {})
    try {
      logCheckout(await checkoutTicketBranch(featureId, cwd, null, harness.project?.base_branch))
    } catch (err) {
      console.log(chalk.red(`\n✗ No se pudo cambiar a la branch ${featureId}: ${err.message}`))
      console.log(chalk.yellow('  Guarda o commitea tus cambios y re-corre.\n'))
      process.exit(1)
    }
  }

  // Snapshot transaccional para merge fresco: ya se hizo checkout de la branch
  // del ticket y todavía no se escribió estado/timeline del cierre.
  if (gate === 'merge' && !closureSnapshot) {
    closureSnapshot = await captureClosureSnapshot(cwd, featureId)
  }
  trackCommand(`approve ${gate}`, featureId, cwd)

  try {
    if (gate === 'docs')  await approveDocs(featureId, cwd, options, harness)
    if (gate === 'tests') await approveTests(featureId, cwd, options, harness)
    if (gate === 'merge') await approveMerge(featureId, harness, cwd, options, { closureSnapshot, closureJournalState })
  } catch (err) {
    if (err?.name === 'InteractiveRequiredError') {
      printCheckpointFromError(err, {
        gate: `Gate ${gate}`,
        artifact: gate === 'merge'
          ? `progress/${featureId}/impl.json`
          : `progress/${featureId}/qa_matrix.md`,
      })
      process.exit(3)
    }
    if (err?.name === 'MissingDecisionError') {
      console.log(chalk.red(`\n✗ ${err.message}`))
      console.log(chalk.yellow('  Usa la flag indicada (o su variable de entorno) y re-corre.\n'))
      process.exit(1)
    }
    throw err
  }
}

// ─── Contratos de core/docs ───────────────────────────────────────────────────
// Gate 1/2 son las instancias de decisión. Gate 3 solo verifica el sello.
async function enforceContracts(featureId, cwd, harness, { gate, final }) {
  const { evaluateContracts, pendingContractBlockers } = await import('../gates/contractsGate.js')
  const result = await evaluateContracts(featureId, cwd, { gate, harness, final })
  const required = result.modes.core === 'required' || result.modes.doc === 'required'

  for (const warning of result.warnings ?? []) {
    console.log(chalk.yellow(`  ⚠ ${warning}`))
  }
  if (result.pending?.core || result.pending?.doc) {
    const blockers = pendingContractBlockers(result)
    const primary = blockers[0] ?? {
      kind: 'contracts',
      decision: 'core_review',
      summary: 'Contratos pendientes de resolución.',
      details: [],
      options: ['Resolver el contrato pendiente y re-correr el gate'],
    }
    const lines = []
    if (result.pending.core && result.core?.review?.conflicts?.length) {
      lines.push(
        `# Current Task: Core Review Conflict`,
        ``,
        `**Ticket:** ${featureId}`,
        ``,
        `## Posiciones`,
        ``,
        '```json',
        JSON.stringify(result.core.review.conflicts, null, 2),
        '```',
        ``,
        `Resolvé con el leader/humano: editá el artefacto fuente o registrá un waiver, y re-corré el gate.`,
      )
    } else {
      const title = primary.kind === 'doc_review' ? 'Doc Review Pending' : 'Core Review Pending'
      lines.push(
        `# Current Task: ${title}`,
        ``,
        `**Ticket:** ${featureId}`,
        ``,
        `## Motivo`,
        ``,
        primary.summary,
        ``,
      )
      if ((primary.details ?? []).length > 0) {
        lines.push('## Detalle', '', '```json', JSON.stringify(primary.details, null, 2), '```', '')
      }
      lines.push('## Siguiente paso')
      for (const option of primary.options ?? []) lines.push(`- ${option}`)
    }
    if (blockers.length > 1) {
      lines.push('', '## Otros bloqueos', '')
      for (const blocker of blockers.slice(1)) lines.push(`- [${blocker.kind}] ${blocker.summary}`)
    }
    await writeCurrent(SESSION_BEHAVIOR + lines.join('\n'), cwd).catch(() => {})
    printPendingCheckpoint({
      ticketId: featureId,
      reason: 'contracts_pending',
      decision: primary.decision,
      artifact: `progress/${featureId}/state.json`,
      summary: primary.summary,
      blockers: blockers.map(blocker => ({
        kind: blocker.kind,
        decision: blocker.decision,
        summary: blocker.summary,
      })),
      details: primary.details ?? [],
      options: primary.options ?? [],
    })
    process.exitCode = 3
    return false
  }
  if ((result.errors ?? []).length > 0) {
    if (required) {
      displayGateFailure(gate, result.errors)
      process.exit(1)
    }
    for (const error of result.errors) console.log(chalk.yellow(`  ⚠ ${error}`))
  }
  return true
}

// ─── Gate 1: Docs ─────────────────────────────────────────────────────────────

async function approveDocs(featureId, cwd, options = {}, harness = null) {
  const { readDurationHistory } = await import('../qa/budget.js')
  const durationHistory = await readDurationHistory(cwd).catch(() => ({}))
  const noWait = options.wait === false
  const budgetMs = () => timeoutMin(options) * 60 * 1000
  // Validar specs
  const result = await checkDocsGate(featureId, cwd)
  if (!result.passed) {
    await recordGateFailure(featureId, 'docs', { errors: result.errors }, cwd).catch(() => {})
    displayGateFailure('docs', result.errors)
    process.exit(1)
  }

  // Mapa de código obligatorio: docs/architecture.md debe declarar la
  // estructura de folders (sección ## Mapa de código o equivalente). El
  // contenido lo defines tú por el flujo correcto (arquitecto + aprobación):
  // el CLI lo exige pero jamás lo inventa.
  {
    const { extractCodeMap } = await import('../architecture/map.js')
    const archPath = join(cwd, 'docs', 'architecture.md')
    const archText = await readFile(archPath, 'utf8').catch(() => null)
    const map = archText === null ? { found: false, dirs: [] } : extractCodeMap(archText)
    if (!map.found) {
      displayGateFailure('docs', [
        archText === null
          ? `docs/architecture.md no existe. Créalo con el arquitecto (harness init o ticket de arquitectura) y re-corre.`
          : `docs/architecture.md sin sección "Mapa de código" (estructura de folders por módulo). ` +
            `Agrégala con el arquitecto — el CLI la exige pero no la inventa — y re-corre. ` +
            `Se aceptan encabezados: Mapa de código, Code map, Estructura del proyecto, Project structure.`,
      ])
      process.exit(1)
    }
  }

  // Detectar nuevas integraciones
  const discoverySummary = await readDiscoverySummary(featureId, cwd).catch(() => null)
  if (discoverySummary) await checkNewIntegrations(discoverySummary, cwd)

  // Si la arquitectura cambió después de generar specs, Gate 1 no aprueba
  // specs obsoletos en silencio.
  {
    const docsStateForStale = await readTicketState(featureId, cwd).catch(() => null)
    if (docsStateForStale?.specs?.stale === true) {
      displayGateFailure('docs', [
        'Specs obsoletos: la arquitectura cambió después de generarlos.',
        `Motivo: ${docsStateForStale.specs.reason ?? 'architecture'}`,
        'Re-corre harness start ' + featureId + ' --force-specs, revisa los specs y vuelve a aprobar.',
      ])
      process.exit(1)
    }
  }

  // Validar la decisión de versión al aprobar specs, no recién en el merge.
  // Un target inválido o una decisión incompleta falla temprano.
  {
    const versionTargets = harness?.project?.versioning?.targets ?? {}
    const versionCheck = normalizeVersionDecisions(discoverySummary ?? {}, versionTargets)
    if ((versionCheck.issues ?? []).length > 0) {
      displayGateFailure('docs', [
        'Decisión de versión inválida en discovery:',
        ...versionCheck.issues.map(issue => `  - ${issue}`),
        'Corrige discovery.version_decisions[] o project.versioning.targets y re-corre.',
      ])
      process.exit(1)
    }
  }

  // D1/D7: con qa.post_impl_matrix=true Gate 1 valida solo docs/entorno; la
  // matriz, su aprobación y los TCs pasan a Gate 2 (QA post-impl). Default
  // false mantiene el flujo legacy intacto.
  const postImplMatrix = harness?.qa?.post_impl_matrix === true
  let currentHash = null
  if (!postImplMatrix) {
  // ── QA agent define la matriz ANTES de implementar (flujo legacy) ───────
  const qaMatrixJson = join(cwd, 'progress', featureId, 'qa_matrix.json')

  if (!await pathExists(qaMatrixJson)) {
    console.log(chalk.cyan('\n→ QA agent must define the test matrix before implementation.\n'))
    const stateForQaHandoff = await readTicketState(featureId, cwd).catch(() => null)
    const introspectionEvidence = (stateForQaHandoff?.environment_preflight?.results ?? [])
      .some(item => item?.kind === 'introspection')
    const introspectionLine = introspectionEvidence
      ? `- Read: \`progress/${featureId}/state.json\` → \`environment_preflight\` contiene la evidencia del probe de introspección read-only (\`qa.introspection\`)\n`
      : ''
    const catalogEvidence = (stateForQaHandoff?.environment_preflight?.mcp_catalog ?? []).length > 0
    const catalogLine = catalogEvidence
      ? `- Read: \`progress/${featureId}/state.json\` → \`environment_preflight.mcp_catalog\` lista las tools MCP disponibles de todos los servers configurados (name/description/inputSchema/access; metadata, sin datos de negocio)\n`
      : ''

    await writeCurrent(
      SESSION_BEHAVIOR +
      `# Current Task: QA Matrix Definition\n\n` +
      `**Ticket:** ${featureId}\n\n` +
      `Define the complete test matrix for this feature as observable acceptance/verification against requirements — not as an implementation guide.\n\n` +
      `## Input\n` +
      `- Read: \`progress/${featureId}/specs/requirements.md\`\n` +
      `- Read: \`progress/${featureId}/specs/design.md\`\n` +
      `- Read: \`progress/${featureId}/discovery.md\`\n` +
      introspectionLine +
      catalogLine +
      `- Read: \`docs/architecture.md\`\n\n` +
      `## Output\n` +
      `Write to: \`progress/${featureId}/qa_matrix.json\` (fuente de verdad; el CLI genera el .md legible)\n` +
      `- Todo check dinámico (\`live-db|live-api|live-ui\`, \`mutates\`, \`requires_clean\`) sin probe ejecutado requiere \`probe_plan\`.\n` +
      `- Antes de cerrar: \`harness qa-validate ${featureId} --check\` y \`--self-test\`/\`--probe\` sobre checks read-only aplicables.\n` +
      `- Prohibido validar comportamiento con regex/grep sobre tokens, comentarios o texto del código; usá comportamiento observable (API/DB/MCP read-only). Un requisito de comportamiento no se cubre solo con static.\n` +
      `- Si hay server MCP configurado (aunque discovery no lo haya declarado), verificá el catálogo en \`environment_preflight.mcp_catalog\` o usá \`harness mcp tools\`/\`harness mcp call\` read-only antes de aseverar nombres de campos/claves/estado; registrá la evidencia o el motivo/fallback si no aplica.\n` +
      `- No persistas datos de negocio (ni de prueba) en \`qa_matrix.json\` ni en artefactos: solo metadata/nombres/tipos. La única evidencia con datos permitida es la de los checks de la propia matriz (datos generados/proporcionados por los tests, con cleanup).\n\n` +
      `Follow the QA agent role instructions in .harness/agents/prompts/qa.md\n`,
      cwd
    )
    await appendGraphifyContextToCurrent(featureId, cwd).catch(() => false)

    if (noWait) {
      console.log(chalk.cyan(`\n→ Instrucciones de QA escritas en progress/current.md`))
      console.log(chalk.cyan(`  Ejecuta el agente QA, luego corre: harness approve docs\n`))
      printPendingCheckpoint({
        ticketId: featureId,
        reason: 'qa_matrix_required',
        decision: 'approveMatrix',
        artifact: `progress/${featureId}/qa_matrix.json`,
      })
      process.exit(2)
    }
    // Hasta el siguiente paso en el mismo run: lanzar el agente configurado
    // (si hay runner) y esperar la matriz sin soltar el flujo (pregunta si
    // seguir al agotar timeout)
    const matrixFiles = [`progress/${featureId}/qa_matrix.json`]
    const { maybeSpawnAgent: spawnQa } = await import('../agents/runner.js')
    const spawnQaRes = await spawnQa({ cwd, timeoutMs: budgetMs(), expectFiles: matrixFiles, ticketId: featureId, role: 'qa' })
    if (!await waitForAgentFilesLoop(matrixFiles, cwd, budgetMs(), 'qa', { workerSpawned: spawnQaRes.spawned })) {
      console.log(chalk.cyan(`  Ejecuta el agente QA, luego corre: harness approve docs\n`))
      return
    }
  }

  // La matriz es un contrato vivo: se re-aprueba si cambió desde Gate 1.
  let qaMatrixForDocs = null
  try {
    qaMatrixForDocs = await readOutput('qa', featureId, cwd)
  } catch (err) {
    displayGateFailure('docs', [`progress/${featureId}/qa_matrix.json ilegible: ${err.message}`])
    process.exit(1)
  }
  let playwrightHash = null
  if (qaMatrixForDocs) {
    const requirements = await readFile(
      join(cwd, 'progress', featureId, 'specs', 'requirements.md'),
      'utf8'
    ).catch(() => '')
    const matrixErrors = validateQaMatrix(qaMatrixForDocs, {
      requirements,
      contractMode: harness?.qa?.acceptance_contract ?? 'legacy',
      execution: harness?.qa?.execution ?? null,
    })
    if (matrixErrors.length > 0) {
      displayGateFailure('docs', matrixErrors)
      process.exit(1)
    }
    const budgetIssues = matrixBudgetIssues(qaMatrixForDocs, harness?.qa?.matrix_budget)
    if (budgetIssues.length > 0) {
      if (harness?.qa?.matrix_budget?.enforce === true) {
        displayGateFailure('docs', budgetIssues)
        process.exit(1)
      }
      console.log(chalk.yellow('\n  ⚠ Presupuesto de matriz excedido (aviso; enforce=false):'))
      for (const issue of budgetIssues) console.log(chalk.yellow(`    - ${issue}`))
      console.log()
    }
    const coverage = coverageSummary(qaMatrixForDocs)
    if (coverage.requirements.length > 0 && coverage.liveCoveragePercent < 100) {
      console.log(chalk.yellow(
        `\n  ⚠ Cobertura viva: ${coverage.liveCoveragePercent}% de requisitos ` +
        `(${coverage.live.length}/${coverage.requirements.length}).`
      ))
      if (coverage.staticOnly.length > 0) {
        console.log(chalk.yellow(
          `    Solo con estático: ${coverage.staticOnly.map(row => row.requirement).join(', ')}`
        ))
      }
      console.log(chalk.gray('  Un requisito de comportamiento no se reporta como 100% si solo tiene checks estáticos.\n'))
    }
    await syncQaMatrixMarkdown(featureId, cwd)
    const playwrightSuite = await checkPlaywrightSuite(featureId, qaMatrixForDocs, cwd)
    if (playwrightSuite.errors.length > 0) {
      displayGateFailure('docs', playwrightSuite.errors)
      process.exit(1)
    }
    playwrightHash = playwrightSuite.hash

    // PR-05: QA no tiene shell. El preflight estático que antes solo corría
    // `qa-validate --check` se ejecuta acá, en Gate 1, para que QA reciba el
    // defecto exacto (expected/cleanup) antes de implementar. No ejecuta checks.
    const { validateQaChecks } = await import('../qa/qaValidation.js')
    const preflight = await validateQaChecks(qaMatrixForDocs, cwd, {
      featureId,
      write: false,
      execute: false,
    })
    if ((preflight.check_defects ?? 0) > 0) {
      displayGateFailure('docs', [
        'QA matrix: contrato de checks inválido (no se ejecutó ningún check):',
        ...(preflight.issues ?? []).map(issue => {
          const where = issue.file
            ? ` [${issue.file}${issue.line ? `:${issue.line}` : ''}${issue.column ? `:${issue.column}` : ''}]`
            : (issue.line ? ` [línea ${issue.line}]` : '')
          return `  - ${issue.check ?? 'check'}${where}: ${issue.error ?? 'error'}`
        }),
        `Corrige progress/${featureId}/qa_matrix.json (expected/cleanup) y re-corre Gate 1.`,
      ])
      process.exit(1)
    }
    const { probeEvidenceCommands } = await import('../qa/qaValidation.js')
    const { testCheckEntries, isCheckReadOnly } = await import('../qa/matrixChecks.js')
    const matrixTests = [
      ...(qaMatrixForDocs.automated_tests ?? []),
      ...(qaMatrixForDocs.manual_tests ?? []),
    ]
    const probeCommands = await probeEvidenceCommands(featureId, cwd)
    const probeErrors = []
    const provisionalChecks = []
    for (const test of matrixTests) {
      const name = String(test?.name ?? 'sin-nombre')
      const entries = testCheckEntries(test)
      const testType = inferCheckType(test)
      const dynamic = ['live-db', 'live-api', 'live-ui'].includes(testType) ||
        test?.mutates === true || test?.requires_clean === true ||
        entries.some(entry => entry.mutates === true || entry.requiresClean === true)
      if (!dynamic) continue
      const planText = String(test?.probe_plan ?? '').trim()
      const planIssues = planText ? probePlanIssues(test, { type: testType }) : []
      const planProblem = planIssues[0] ?? null
      const hasValidPlan = Boolean(planText) && !planProblem
      if (planProblem) {
        probeErrors.push(`${name}: ${planProblem}`)
        provisionalChecks.push({ name, command: null, kind: 'probe_plan' })
      }
      for (const entry of entries) {
        const readOnly = isCheckReadOnly(test, entry)
        const hasProbe = Boolean(entry.command && probeCommands.has(entry.command))
        if (readOnly && !hasProbe && !hasValidPlan && !planProblem) {
          probeErrors.push(`${name}: check dinámico read-only sin probe: ${entry.command ?? '(sin comando)'}`)
          provisionalChecks.push({ name, command: entry.command ?? null, kind: 'read_only' })
        }
        if (!readOnly && !hasValidPlan && !planProblem) {
          probeErrors.push(`${name}: check dinámico mutante sin probe_plan`)
          provisionalChecks.push({ name, command: entry.command ?? null, kind: 'mutating' })
        }
      }
    }
    const provisionalMode = harness?.qa?.provisional_matrix === true
    if (probeErrors.length > 0 && harness?.qa?.probe_required === true) {
      if (provisionalMode) {
        await updateTicketState(featureId, {
          gates: {
            docs: {
              provisional_probe_checks: provisionalChecks,
              provisional_set_at: new Date().toISOString(),
            },
          },
        }, cwd).catch(() => {})
        console.log(chalk.yellow(
          '  ⚠ Matriz provisional: hay checks dinámicos sin probe/probe_plan. ' +
          'Gate 2 exigirá completar el probe/plan antes de ejecutar.'
        ))
      } else {
        displayGateFailure('docs', [
          'QA matrix: falta validar el instrumento antes de implementar:',
          ...probeErrors.map(error => `  - ${error}`),
          'Corre harness qa-validate --probe o declara probe_plan; luego re-corre Gate 1.',
        ])
        process.exit(1)
      }
    } else {
      await updateTicketState(featureId, {
        gates: { docs: { provisional_probe_checks: [] } },
      }, cwd).catch(() => {})
    }
    if (probeErrors.length > 0 && !(provisionalMode && harness?.qa?.probe_required === true)) {
      console.log(chalk.yellow(
        '  ⚠ Hay checks sin probe/probe_plan. El instrumento no se validó antes de implementar: ' +
        'corre harness qa-validate --probe.'
      ))
    }
  }
  const approvalState = qaMatrixForDocs
    ? await resolveMatrixApproval(featureId, qaMatrixForDocs, cwd)
    : { status: 'none', currentHash: null, healed: false }
  if (approvalState.healed) {
    console.log(chalk.cyan('  ↻ Aprobación de la matriz reconstruida desde state.json (el hash coincide)'))
  }
  currentHash = approvalState.currentHash ?? (qaMatrixForDocs ? matrixHash(qaMatrixForDocs) : null)
  const criteriaChanged = Boolean(qaMatrixForDocs) &&
    (approvalState.status === 'changed' || approvalState.status === 'missing')
  const executionChanged = Boolean(qaMatrixForDocs) && approvalState.status === 'execution_changed'
  if (executionChanged) {
    console.log(chalk.yellow('  ⚠ Cambió el plan de ejecución; el criterio aprobado sigue vigente.'))
    const approved = await askConfirm('approveExecution', {
      message: '¿Apruebo el nuevo plan de ejecución? (el criterio no cambia)',
      options,
      flag: '--approve-execution',
      promptDefault: true,
      checkpoint: {
        artifact: `progress/${featureId}/qa_matrix.json`,
        summary: 'Cambió la mecánica de ejecución, no el criterio.',
      },
    })
    if (!approved) process.exit(0)
    await writeMatrixApproval(featureId, qaMatrixForDocs, cwd, {
      mode: hasInteractiveTTY() ? 'interactive' : 'non-interactive',
      execution_reapproved: true,
    })
  }
  if (approvalState.status === 'missing') {
    console.log(chalk.yellow('  ⚠ No hay registro de aprobación de la matriz (ni qa_approval.json ni state.json).'))
  }
  const docsApproved = (await getByJiraId(featureId, cwd))?.status === 'in_progress'
  const needsApproval = !docsApproved || criteriaChanged

  // Gate 1 evalúa solo discovery/arquitecto. Los candidatos de implementación
  // quedan para Gate 2; un conflicto de arquitectura sí detiene acá.
  if (!await enforceContracts(featureId, cwd, harness, { gate: 'docs', final: false })) return

  let linkedForDocs = []
  if (qaMatrixForDocs) {
    try {
      linkedForDocs = await getLinkedTestCases(featureId)
    } catch (err) {
      displayGateFailure('docs', [`No se pudieron leer los TCs de Jira: ${err.message}`])
      process.exit(1)
    }
  }
  const plan = qaMatrixForDocs ? reconcileTestCases(qaMatrixForDocs, linkedForDocs) : null
  const planTouchesJira = Boolean(plan) &&
    (plan.create.length > 0 || plan.update.length > 0 || plan.retire.length > 0)
  // Materializar TCs ya aprobados también es una escritura en Jira: el líder
  // pregunta con question y re-corre con la respuesta.
  if (planTouchesJira && !needsApproval && !hasDecision('approveMatrix', options)) {
    printQaCheckpointSummary({
      featureId,
      qaJson: qaMatrixForDocs,
      plan,
      title: 'TCs pendientes en Jira',
      history: durationHistory,
      execution: harness?.qa?.execution,
    })
    const applyTcs = await askConfirm('approveMatrix', {
      message: 'Hay TCs pendientes en Jira: ¿aplico los cambios?',
      options,
      flag: '--approve-matrix',
      promptDefault: true,
      checkpoint: {
        artifact: `progress/${featureId}/qa_matrix.md`,
        summary: matrixSummary(qaMatrixForDocs, plan),
      },
    })
    if (!applyTcs) process.exit(0)
  }

  if (!needsApproval) {
    console.log(chalk.gray(`  ○ Gate 1 ya aprobado y matriz sin cambios — reconciliando TCs`))
  } else {
    if (docsApproved && criteriaChanged) {
      console.log(chalk.yellow(`  ⚠ La matriz cambió desde la aprobación anterior — requiere re-aprobación`))
      const previousTests = approvalState.approval?.tests
      if (previousTests) {
        const delta = matrixDelta(previousTests, qaMatrixForDocs)
        console.log(chalk.gray(`    Delta: ${formatMatrixDelta(delta)}`))
      }
    }
    // Resumen compacto: el detalle vive en qa_matrix.md, no en el chat.
    printQaCheckpointSummary({
      featureId,
      qaJson: qaMatrixForDocs,
      plan,
      title: docsApproved ? 'QA Matrix — re-aprobación' : 'QA Matrix',
      history: durationHistory,
      execution: harness?.qa?.execution,
    })

    const qaApproved = await askConfirm('approveMatrix', {
      message: docsApproved
        ? '¿Re-apruebas la QA matrix tras el cambio? El CLI reconciliará los TCs en Jira.'
        : '¿Apruebas la QA matrix? El programador la usará para implementar.',
      options,
      checkpoint: {
        artifact: `progress/${featureId}/qa_matrix.md`,
        summary: matrixSummary(qaMatrixForDocs, plan),
      },
      flag: '--approve-matrix',
      promptDefault: true,
    })

    if (!qaApproved) {
      console.log(chalk.yellow('\nEdita progress/qa_matrix_' + featureId + '.json y vuelve a correr harness approve docs.\n'))
      process.exit(0)
    }
  }

  // Gate 1 materializa/reconcilia los TCs. La matriz manda; lo que sobra se
  // retira (deslinkea + label retired) y lo que cambia se actualiza.
  if (qaMatrixForDocs && plan) {
    const spinnerTcs = ora('Reconciling test cases in Jira...').start()
    try {
      const applied = await applyReconciliation(plan, {
        matrix: qaMatrixForDocs,
        parentTicketId: featureId,
        featureId,
        cwd,
      })
      await writeOutput('qa', featureId, applied.matrix, cwd)
      spinnerTcs.succeed('Test cases reconciliados con la matriz')

      for (const tc of applied.created) {
        try {
          await updateTestCaseStatus(
            tc.id,
            tc.category === 'automated' ? 'In Progress' : 'Ready for Testing'
          )
        } catch { /* best-effort */ }
      }
      for (const retired of applied.retired) {
        const suffix = retired.errors?.length
          ? ` — avisos: ${retired.errors.join('; ')}`
          : ''
        console.log(chalk.yellow(`  ○ Retirado ${retired.id} ${retired.summary ?? ''}${suffix}`))
      }
      if (applied.manualOrphans.length > 0) {
        console.log(chalk.yellow(
          `  ⚠ TCs manuales fuera de la matriz (no se tocan): ` +
          applied.manualOrphans.map(tc => `${tc.id} ${tc.summary}`).join(', ')
        ))
      }
      if (applied.missing.length > 0) {
        displayGateFailure('docs', [
          `No se pudo mapear jira_test_case_id para: ${applied.missing.join(', ')}. ` +
          `Revisa los TCs creados/linkeados en Jira y re-corre.`,
        ])
        process.exit(1)
      }

      await writeMatrixApproval(featureId, applied.matrix, cwd, {
        mode: hasInteractiveTTY() ? 'interactive' : 'non-interactive',
        playwright_hash: playwrightHash,
      })
    } catch (err) {
      spinnerTcs.fail(`No se pudieron reconciliar los test cases: ${err.message}`)
      displayGateFailure('docs', [
        `No se pudieron reconciliar los test cases en Jira: ${err.message}`,
      ])
      process.exit(1)
    }
  } else if (qaMatrixForDocs) {
    await writeMatrixApproval(featureId, qaMatrixForDocs, cwd, {
      mode: hasInteractiveTTY() ? 'interactive' : 'non-interactive',
      playwright_hash: playwrightHash,
    })
  }
  } // fin del bloque de matriz legacy en Gate 1

  // Transicionar estado: Gate 1 aprueba specs → inicia implementación (in_progress)
  const currentFeatureD = await getByJiraId(featureId, cwd)
  const prevStatusD = currentFeatureD?.status ?? 'unknown'
  if (currentFeatureD?.status === 'pending' || currentFeatureD?.status === 'discovering') {
    await transition(featureId, 'spec_ready', cwd)
  }
  const afterDocs = await getByJiraId(featureId, cwd)
  if (afterDocs?.status === 'spec_ready') {
    await transition(featureId, 'in_progress', cwd)
  }
  await setTicketStatus(featureId, 'in_progress', cwd).catch(() => {})
  await jiraTransition(
    featureId,
    'in_progress',
    postImplMatrix
      ? 'Specs approved — starting implementation'
      : 'Specs and QA matrix approved — starting implementation',
    cwd
  )
  await appendHistory(
    `[harness approve docs] Gate 1 aprobado | ${featureId} | ` +
    `prev: ${prevStatusD} → in_progress | ` +
    `${postImplMatrix ? 'sin matriz en Gate 1 (post_impl_matrix)' : 'QA matrix aprobada'} | ` +
    `${new Date().toISOString()} | ${process.env.USER ?? process.env.USERNAME ?? 'unknown'}`,
    cwd
  )
  await updateCheckpoints('docs', cwd)
  if (postImplMatrix) {
    await updateTicketState(featureId, { flow_mode: 'post_impl_matrix' }, cwd).catch(() => {})
  }
  await recordGateApproval(featureId, 'docs', {
    inputHash: postImplMatrix ? null : currentHash,
    extra: { matrix_hash: postImplMatrix ? null : currentHash, status: 'approved' },
  }, cwd).catch(() => {})
  await resolveDefectsBefore(featureId, new Date().toISOString(), {
    cwd, gate: 'docs', kinds: ['artifact_invalid'],
  }).catch(() => {})
  displayGateSuccess('docs')

  // Handoff al programador: sin current.md el gate se detenía aquí y el
  // agente nunca sabía que le tocaba (mismo patrón que discovery/QA).
  // Si la implementación ya está válida y marcada, no se re-emite el handoff.
  {
    const handoffFeature = await getByJiraId(featureId, cwd).catch(() => null)
    const handoffImpl = await validateAgentOutput('programador', featureId, 0, cwd, {
      recordDefect: false,
    }).catch(() => ({ valid: false }))
    if (handoffFeature?.impl_done && handoffImpl.valid) {
      console.log(chalk.gray('  ○ Implementación ya válida — handoff no re-emitido. Corre: harness approve tests\n'))
      if (noWait) {
        printPendingCheckpoint({
          ticketId: featureId,
          reason: 'implementation_ready',
          decision: 'approveTests',
          artifact: `progress/${featureId}/impl.json`,
        })
        process.exitCode = 2
      }
      return
    }
  }
  const matrixForProgHandoff = postImplMatrix ? null : await readOutput('qa', featureId, cwd).catch(() => null)
  const automatedNamesForHandoff = (matrixForProgHandoff?.automated_tests ?? [])
    .map(test => String(test?.name ?? '').trim())
    .filter(Boolean)
  const testsRunHandoffRule = automatedNamesForHandoff.length > 0
    ? `- En \`tests_run\` declar\u00e1 una entrada 1:1 (nombre exacto) para: ${automatedNamesForHandoff.map(n => `\`${n}\``).join(', ')}\n`
    : ''
  const matrixInputLines = postImplMatrix
    ? `- La QA matrix/suite se define **después** de tu implementación (post-impl); no la esperes ni la uses como guía de diseño.\n`
    : `- Read: \`progress/${featureId}/qa_matrix.md\` (verificación de aceptación; no dicta implementación)\n` +
      `- Read: \`progress/${featureId}/qa_matrix.json\` — incluye \`jira_test_case_id\`; úsalo en \`impl.json\`\n`
  const implOutputLine = postImplMatrix
    ? `- Write to: \`progress/${featureId}/impl.json\` (files_modified, gates[], lessons, mcp_evidence, core_candidates; \`tests_run\` opcional/legacy: Gate 2 lo deriva de la evidencia de QA)\n`
    : `- Write to: \`progress/${featureId}/impl.json\` (solo tests que corren de verdad)\n` + testsRunHandoffRule
  const { buildMcpCatalogHandoffNote } = await import('../state/mcpHandoff.js')
  const programadorMcpNote = await buildMcpCatalogHandoffNote(featureId, cwd).catch(() => '')
  await writeCurrent(
    SESSION_BEHAVIOR +
    `# Current Task: Implementación\n\n` +
    `**Ticket:** ${featureId}\n\n` +
    `Implementa el comportamiento de requirements/design/tasks/discovery. La QA matrix es verificación de aceptación (resultado observable), no una guía de implementación ni una especificación de cómo programar.\n\n` +
    `## Input\n` +
    `- Check: \`progress/${featureId}/roast.md\` — si existe, léelo PRIMERO como contexto prioritario\n` +
    matrixInputLines +
    `- Read: \`progress/${featureId}/specs/requirements.md\`\n` +
    `- Read: \`progress/${featureId}/specs/design.md\`\n` +
    `- Read: \`progress/${featureId}/specs/tasks.md\`\n` +
    `- Read: \`progress/${featureId}/discovery.md\` + \`discovery.json\`\n` +
    programadorMcpNote +
    `- Read: \`docs/architecture.md\`\n\n` +
    `## Output\n` +
    `- Código implementado desde requirements/design/tasks/discovery\n` +
    `- La suite Playwright, \`playwright.config.ts\`/\`testMatch\` y los checks/matriz son propiedad de QA: no los edites ni adaptes código/comentarios para satisfacer regex/tokens de un check; reportá \`check_defect\`/\`instrument_suspect\` al owner QA\n` +
    implOutputLine +
    `- Declar\u00e1 en \`gates[]\` un gate de build/typecheck del proyecto con \`run_id\`, estado terminal y \`evidence\`\n` +
    `- En \`files_modified\`: declara el código/config/migraciones Y todos los archivos bajo \`progress/${featureId}/\` que creaste o modificaste (specs, discovery, context, arch_diff...). Lo no declarado no se revisa ni se commitea.\n` +
    (postImplMatrix
      ? `- Los checks (\`check\` o \`checks\`) de la matriz los define QA después y los ejecuta el CLI en Gate 2; no busques ni adivines la matriz.\n\n`
      : `- Los checks (\`check\` o \`checks\`) de la matriz los ejecuta el CLI en Gate 2 (el exit code decide): deben pasar en verde real, no basta declararlos.\n\n`) +
    `Follow the programador role instructions in .harness/agents/prompts/programador.md\n`,
    cwd
  )
  await appendGraphifyContextToCurrent(featureId, cwd).catch(() => false)

  if (noWait) {
    console.log(chalk.cyan('\n→ Instrucciones del programador escritas en progress/current.md'))
    // Re-run con impl ya existente y válida: no pedir al humano que repita
    // trabajo — validar lo que hay en disco y marcar impl_done para que el
    // state-machine no bloquee el merge después.
    const existingImpl = await validateAgentOutput('programador', featureId, 0, cwd, { recordDefect: false })
    if (existingImpl.valid) {
      const { readList, writeList } = await import('../state/featureList.js')
      const features = await readList(cwd)
      const idx = features.findIndex(f => f.jira_id === featureId)
      if (idx !== -1) {
        if (!features[idx].impl_done) {
          features[idx] = { ...features[idx], impl_done: true }
          await writeList(features, cwd)
        }
        console.log(chalk.cyan('  Impl existente válida — impl_done marcado. Corre: harness approve tests\n'))
        return
      }
    }
    console.log(chalk.cyan('  Ejecuta el agente programador, luego corre: harness approve tests\n'))
    printPendingCheckpoint({
      ticketId: featureId,
      reason: 'implementation_required',
      decision: 'approveTests',
      artifact: `progress/${featureId}/impl.json`,
    })
    process.exitCode = 2
    return
  }
  // Si hay runner configurado: spawnear agente y esperar
  const { harness: harnessConfig } = await loadConfig(cwd)
  const hasRunner = Boolean(harnessConfig.agents?.runner)
  if (hasRunner) {
    const spawnProgRes = await maybeSpawnAgent({ cwd, timeoutMs: budgetMs(), expectFiles: [`progress/${featureId}/impl.json`], ticketId: featureId, role: 'programador', phase: 'implementation' })
    if (await waitForAgentFilesLoop([`progress/${featureId}/impl.json`], cwd, budgetMs(), 'programador', { workerSpawned: spawnProgRes.spawned })) {
      const implValidation = await validateAgentOutput('programador', featureId, 0, cwd, { recordDefect: false })
      if (!implValidation.valid) {
        console.log(chalk.red('\n✗ Output del programador inválido:'))
        for (const err of implValidation.errors) console.log(chalk.red(`  ${err}`))
        console.log(chalk.yellow('\nCorrige el output y re-ejecuta: harness approve docs\n'))
        process.exit(1)
      }
      const { readList, writeList } = await import('../state/featureList.js')
      const features = await readList(cwd)
      const idx = features.findIndex(f => f.jira_id === featureId)
      if (idx !== -1) {
        features[idx] = { ...features[idx], impl_done: true }
        await writeList(features, cwd)
      }
      console.log(chalk.cyan('  Impl válida — corre: harness approve tests\n'))
    } else {
      console.log(chalk.cyan('  Ejecuta el agente programador, luego corre: harness approve tests\n'))
    }
  } else {
    // Sin runner: validar lo que ya exista en disco (el agente externo deja
    // los archivos y el humano re-corre el comando). Si el impl es válido,
    // marcar impl_done — si no, el merge quedaría bloqueado para siempre
    // aunque Gates 1/2 estén en verde.
    const existingImpl = await validateAgentOutput('programador', featureId, 0, cwd, { recordDefect: false })
    if (existingImpl.valid) {
      const { readList, writeList } = await import('../state/featureList.js')
      const features = await readList(cwd)
      const idx = features.findIndex(f => f.jira_id === featureId)
      if (idx !== -1 && !features[idx].impl_done) {
        features[idx] = { ...features[idx], impl_done: true }
        await writeList(features, cwd)
        console.log(chalk.cyan('  Impl válida — impl_done marcado. Corre: harness approve tests\n'))
      } else {
        console.log(chalk.cyan('\n→ Instrucciones del programador escritas en progress/current.md'))
        console.log(chalk.cyan('  Ejecuta el agente programador, luego corre: harness approve tests\n'))
      }
    } else {
      console.log(chalk.cyan('\n→ Instrucciones del programador escritas en progress/current.md'))
      console.log(chalk.cyan('  Ejecuta el agente programador, luego corre: harness approve tests\n'))
    }
  }
}

// ─── Gate 2: Tests ────────────────────────────────────────────────────────────

// Marca los automáticos que la máquina verificó (todos si salió verde).
// Mapea matriz → TC (creados + linkeados) y escribe Pass/Done con evidencia.
// Solo automáticos: los manuales los marca el humano tras ejecutarlos.
async function markGate2Automated(featureId, qaMatrix, passedNames, overallGreen, cwd, { trustGlobal = false } = {}) {
  const automated = qaMatrix?.automated_tests ?? []
  if (automated.length === 0) return
  if (overallGreen && !trustGlobal && (passedNames ?? []).length === 0) {
    console.log(chalk.yellow(
      '\n  ⚠ El comando de tests pasó en verde global, pero no reportó nombres de tests. ' +
      'No se marca ningún TC como validado. Si el comando cubre toda la matriz, ' +
      're-corre con --trust-global-tests.\n'
    ))
  }
  const linked = await getLinkedTestCases(featureId).catch(() => [])
  const detail = `[harness] Validación máquina en verde (${new Date().toISOString().slice(0, 10)}) — approve tests Gate 2`
  const marked = await markAutomatedValidated(automated,
    { createdTCs: [], linkedTcs: linked, passedNames, overallGreen, detail, trustGlobal })
  for (const [name, st] of Object.entries(marked)) {
    if (st?.status) console.log(chalk.green(`  ✓ ${name} → ${st.status} en Jira`))
    else console.log(chalk.yellow(`  ○ ${name} sin TC en Jira o sin transición — queda pendiente`))
  }
}

// HC-14: review antes de Gate 2. Un review aprobado es válido solo si es más
// reciente que el impl.json que revisó; si el programador volvió a escribir
// impl.json, el review queda invalidado y se pide de nuevo.
// Huella del contenido revisado: `files_modified` es el contrato del ticket.
// `artifacts` (estado, evidencia, derivados) se commitea pero NO entra en la
// huella: el gate lo agrega después del review y no debe invalidarlo (A-27).
export async function reviewIsCurrent(featureId, cwd) {
  // No degradar un artefacto ilegible a "review pendiente": si el JSON está
  // roto, el error accionable debe llegar al humano.
  const review = await readOutput('reviewer', featureId, cwd)
  if (!review?.approved) return false
  const scopeMatches = async (stored) => {
    if (!stored) return false
    const current = await reviewScopeHash(featureId, cwd).catch(() => null)
    if (current && current === stored) return true
    // Compatibilidad con reviews legacy scope v1 (incluían arch_diff.md en el
    // hash de producto). No reabre un review vigente por upgrade de CLI.
    const legacy = await reviewScopeHash(featureId, cwd, { legacy: true }).catch(() => null)
    return Boolean(legacy && legacy === stored)
  }
  // H4: el fingerprint es el contenido revisado (archivos, specs, matriz y
  // arquitectura), no solo el contrato de impl.json. Un doc fuera de scope no
  // invalida; un cambio de contenido dentro del scope sí.
  if (review.scope_hash) {
    return scopeMatches(review.scope_hash)
  }
  // A-17: si el review guardó la huella del impl que revisó, el mtime deja de
  // importar. El gate puede reescribir impl.json sin invalidar el review si el
  // contenido revisado no cambió.
  if (review.impl_hash) {
    const current = await implReviewHash(featureId, cwd)
    return Boolean(current && current === review.impl_hash)
  }
  // El CLI crea un snapshot antes del reviewer. Un review sin hashes es
  // vigente si el contenido actual coincide con ese snapshot. Así el reviewer
  // no necesita escribir campos internos y no hay deadlock.
  const snapshot = await readReviewSnapshot(featureId, cwd)
  if (!snapshot?.scope_hash) return false
  return scopeMatches(snapshot.scope_hash)
}

// Guarda en review.json la huella del impl que el reviewer aprobó. Se llama
// solo cuando el review ya pasó reviewIsCurrent; así futuras reescrituras del
// gate con el mismo contenido no lo invalidan (A-17).
async function stampReviewScopeHash(featureId, cwd) {
  const review = await readOutput('reviewer', featureId, cwd).catch(() => null)
  if (!review?.approved) return
  const hash = await implReviewHash(featureId, cwd)
  const scopeHash = await reviewScopeHash(featureId, cwd).catch(() => null)
  if (!scopeHash) return
  if (review.scope_hash === scopeHash && review.impl_hash === hash) return
  const entries = await reviewScopeEntries(featureId, cwd).catch(() => [])
  await writeOutput('reviewer', featureId, {
    ...review,
    ...(hash ? { impl_hash: hash } : {}),
    scope_hash: scopeHash,
    // Trazabilidad: qué se revisó exactamente. Un cambio fuera de esta lista
    // no exige re-review.
    reviewed_scope: entries.map(entry => entry.path),
  }, cwd).catch(() => {})
}

export async function writeReviewHandoff(featureId, cwd) {
  // Si la review ya es vigente, no se re-emite el handoff.
  if (await reviewIsCurrent(featureId, cwd).catch(() => false)) return false
  // El CLI congela lo que el reviewer va a revisar. El reviewer no escribe
  // hashes; el CLI los estampa después de verificar que el contenido no cambió.
  await writeReviewSnapshot(featureId, cwd).catch(() => null)
  const stateForReview = await readTicketState(featureId, cwd).catch(() => null)
  const { buildMcpCatalogHandoffNote } = await import('../state/mcpHandoff.js')
  const reviewCatalogLine = await buildMcpCatalogHandoffNote(featureId, cwd).catch(() => '') ||
    ((stateForReview?.environment_preflight?.mcp_catalog ?? []).length > 0
      ? `- MCP configurado: \`progress/${featureId}/state.json\` → \`environment_preflight.mcp_catalog\`; si el ticket toca metadata/permisos/estado externo, verificá read-only y registrá evidencia o justificá por qué no aplica.\n`
      : '')
  await writeCurrent(
    SESSION_BEHAVIOR +
    `# Current Task: Code Review\n\n` +
    `**Ticket:** ${featureId}\n\n` +
    `Revisa la implementación contra specs y decisiones arquitecturales.\n\n` +
    `## Input\n` +
    `- Read: \`progress/${featureId}/review_input.json\` (snapshot de lo revisado)\n` +
    `- Read: \`progress/${featureId}/impl.json\` (archivos modificados)\n` +
    `- Read: \`progress/${featureId}/specs/requirements.md\`\n` +
    `- Read: \`progress/${featureId}/specs/design.md\`\n` +
    `- Read: \`progress/${featureId}/specs/tasks.md\` (cada ítem debe mapear a files_modified)\n` +
    `- Read: \`progress/${featureId}/qa_matrix.json\`\n` +
    reviewCatalogLine +
    `- Read: \`docs/architecture.md\`\n\n` +
    `## Output\n` +
    `- Write to: \`progress/${featureId}/review.json\` (approved: true solo si todo cubierto)\n` +
    `- Si es revisión y no hay archivos de producto cambiados, usá \`mode: "full"\`; delta solo con \`delta_files\` no vacío.\n\n` +
    `Follow the reviewer role instructions in .harness/agents/prompts/reviewer.md\n`,
    cwd
  )
  await appendGraphifyContextToCurrent(featureId, cwd).catch(() => false)
}

// 6.6: handoff post-impl al QA cuando la matriz todavía no existe y el proyecto
// usa `qa.post_impl_matrix=true`. QA valida la implementación real.
export async function writeQaPostImplHandoff(featureId, cwd) {
  const stateForQa = await readTicketState(featureId, cwd).catch(() => null)
  const introspectionEvidence = (stateForQa?.environment_preflight?.results ?? [])
    .some(item => item?.kind === 'introspection')
  const catalogEvidence = (stateForQa?.environment_preflight?.mcp_catalog ?? []).length > 0
  const { buildMcpCatalogHandoffNote } = await import('../state/mcpHandoff.js')
  const mcpNote = await buildMcpCatalogHandoffNote(featureId, cwd).catch(() => '')
  await writeCurrent(
    SESSION_BEHAVIOR +
    `# Current Task: QA Matrix (post-implementation)\n\n` +
    `**Ticket:** ${featureId}\n\n` +
    `La implementación ya existe (\`progress/${featureId}/impl.json\`). Escribí la matriz final de QA y la suite para **validar la implementación**, no para guiar su diseño.\n\n` +
    `## Criterio de admisibilidad §4.5\n` +
    `- Leé en orden: requirements → design/architecture (DA) → discovery (entorno/servicios/MCP) → \`impl.json\` solo para saber qué ejercitar; nunca extraigas criterios del código.\n` +
    `- Todo \`automated_tests[].covers\` traza a un \`R{n}\` existente; sin test sin covers ni covers sin requerimiento.\n` +
    `- Prohibido regex/grep sobre tokens, comentarios, nombres internos o estructura interna del código; \`static\` solo para contratos reales (manifiesto/JSON/AST/schema), nunca comportamiento.\n` +
    `- \`expected\`/\`result\` observable; umbrales con \`source\` + \`measured_at\`; \`live-db\` con probe/plan de schema concreto; mutantes con fixture único + cleanup + assert por registro.\n` +
    `- Filtro: si el programador lo hubiera implementado distinto y cumpliera R/DA, ¿el check sigue siendo válido? Si no, descartalo.\n` +
    `- QA es dueño de la suite y de \`playwright.config.ts\`/\`testMatch\`: cubrí \`progress/${featureId}/playwright/**/*.spec.ts\` o el glob general \`progress/*/playwright/**/*.spec.ts\`.\n\n` +
    `## Input\n` +
    `- Read: \`progress/${featureId}/specs/requirements.md\`\n` +
    `- Read: \`progress/${featureId}/specs/design.md\`\n` +
    `- Read: \`progress/${featureId}/specs/tasks.md\`\n` +
    `- Read: \`progress/${featureId}/discovery.md\` + \`discovery.json\`\n` +
    `- Read: \`progress/${featureId}/impl.json\` (solo para ejercitar la implementación)\n` +
    (introspectionEvidence ? `- Read: \`progress/${featureId}/state.json\` → \`environment_preflight\` (introspección read-only)\n` : '') +
    (catalogEvidence ? `- Read: \`progress/${featureId}/state.json\` → \`environment_preflight.mcp_catalog\` (metadata MCP)\n` : '') +
    mcpNote +
    `- Read: \`docs/architecture.md\`\n\n` +
    `## Output\n` +
    `- Write to: \`progress/${featureId}/qa_matrix.json\` (fuente de verdad; el CLI genera el .md)\n` +
    `- Suite/checks bajo \`progress/${featureId}/\` y \`testMatch\` actualizado si hay UI.\n` +
    `- Antes de cerrar: \`harness qa-validate ${featureId} --check\` y \`--self-test\`/\`--probe\` sobre checks read-only aplicables.\n` +
    `- El snapshot \`review_input.json\` lo genera el CLI en el handoff QA→reviewer; no lo escribas a mano.\n\n` +
    `Follow the QA agent role instructions in .harness/agents/prompts/qa.md\n`,
    cwd
  )
  await appendGraphifyContextToCurrent(featureId, cwd).catch(() => false)
}

async function approveTests(featureId, cwd, options = {}, harness = null) {
  const { readDurationHistory } = await import('../qa/budget.js')
  const durationHistory = await readDurationHistory(cwd).catch(() => ({}))
  const noWait = options.wait === false
  const budgetMs = () => timeoutMin(options) * 60 * 1000
  // FIX: resultado del bucle en scope de funcion; el bloque que ejecuta
  // retryLoop lo asigna y la referencia posterior ya no lanza ReferenceError.
  let loopResult = null
  let gate2Tcs = null
  if (options.manualDone === true) {
    console.log(chalk.yellow('\n  --manual-done solo aplica a `approve merge`; se ignora en tests.\n'))
  }
  const postImplMatrix = harness?.qa?.post_impl_matrix === true
  const qaMatrixPathForGate2 = join(cwd, 'progress', featureId, 'qa_matrix.json')
  if (postImplMatrix && !await pathExists(qaMatrixPathForGate2)) {
    const implPath = join(cwd, 'progress', featureId, 'impl.json')
    if (!await pathExists(implPath)) {
      console.log(chalk.cyan('\n→ Implementación requerida antes de QA: falta progress/' + featureId + '/impl.json'))
      printPendingCheckpoint({
        ticketId: featureId,
        reason: 'implementation_required',
        decision: 'approveTests',
        artifact: `progress/${featureId}/impl.json`,
      })
      process.exitCode = 2
      return
    }
    await writeQaPostImplHandoff(featureId, cwd)
    console.log(chalk.cyan('\n→ QA post-impl pendiente: la matriz se define sobre la implementación'))
    console.log(chalk.cyan('  Instrucciones en progress/current.md; ejecuta el agente QA y re-corre: harness approve tests ' + featureId + '\n'))
    printPendingCheckpoint({
      ticketId: featureId,
      reason: 'qa_matrix_required',
      decision: 'approveMatrix',
      artifact: `progress/${featureId}/qa_matrix.json`,
    })
    process.exitCode = 2
    return
  }

  // La matriz pudo cambiar durante impl/QA. Detectarlo, re-aprobar y
  // reconciliar TCs ANTES de validar impl.json y ejecutar checks.
  const qaMatrixForGate2 = await readOutput('qa', featureId, cwd).catch(() => null)
  let currentPlaywrightHash = null
  if (qaMatrixForGate2) {
    // §4.5/D4: en modo post-impl la matriz se valida antes de aprobar/reconciliar
    // TCs, para no crear TCs sobre una matriz inválida.
    if (postImplMatrix) {
      const requirementsForMatrix = await readFile(
        join(cwd, 'progress', featureId, 'specs', 'requirements.md'),
        'utf8'
      ).catch(() => '')
      const matrixErrors = validateQaMatrix(qaMatrixForGate2, {
        requirements: requirementsForMatrix,
        contractMode: harness?.qa?.acceptance_contract ?? 'legacy',
        execution: harness?.qa?.execution ?? null,
        postImplMatrix: true,
      })
      if (matrixErrors.length > 0) {
        displayGateFailure('tests', matrixErrors)
        process.exit(1)
      }
    }
    const gate2Suite = await checkPlaywrightSuite(featureId, qaMatrixForGate2, cwd)
    if (gate2Suite.errors.length > 0) {
      displayGateFailure('tests', gate2Suite.errors)
      process.exit(1)
    }
    if (gate2Suite.required) {
      const testMatch = await validatePlaywrightTestMatch(featureId, cwd)
      if (!testMatch.ok) {
        displayGateFailure('tests', [testMatch.hint])
        process.exit(1)
      }
    }
    currentPlaywrightHash = gate2Suite.hash
    const totalTests = (qaMatrixForGate2.automated_tests?.length ?? 0) +
      (qaMatrixForGate2.manual_tests?.length ?? 0)
    const approvalState = await resolveMatrixApproval(featureId, qaMatrixForGate2, cwd)
    if (approvalState.healed) {
      console.log(chalk.cyan('  ↻ Aprobación de la matriz reconstruida desde state.json (el hash coincide)'))
    }
    const criteriaChanged = approvalState.status === 'changed' || approvalState.status === 'missing'
    const executionChanged = approvalState.status === 'execution_changed'
    if (executionChanged) {
      console.log(chalk.yellow('  ⚠ Cambió el plan de ejecución; el criterio aprobado sigue vigente.'))
      const approved = await askConfirm('approveExecution', {
        message: '¿Apruebo el nuevo plan de ejecución? (el criterio no cambia)',
        options,
        flag: '--approve-execution',
        promptDefault: true,
        checkpoint: {
          artifact: `progress/${featureId}/qa_matrix.json`,
          summary: 'Cambió la mecánica de ejecución, no el criterio.',
        },
      })
      if (!approved) process.exit(0)
      await writeMatrixApproval(featureId, qaMatrixForGate2, cwd, {
        mode: hasInteractiveTTY() ? 'interactive' : 'non-interactive',
        execution_reapproved: true,
        playwright_hash: currentPlaywrightHash,
      })
    }
    const changed = criteriaChanged ||
      (approvalState.approval?.playwright_hash ?? null) !== currentPlaywrightHash
    if (approvalState.status === 'missing') {
      console.log(chalk.yellow('  ⚠ No hay registro de aprobación de la matriz (ni qa_approval.json ni state.json).'))
    }
    let linkedForGate2 = []
    try {
      linkedForGate2 = await getLinkedTestCases(featureId)
    } catch (err) {
      displayGateFailure('tests', [`No se pudieron leer los TCs de Jira: ${err.message}`])
      process.exit(1)
    }
    const plan = reconcileTestCases(qaMatrixForGate2, linkedForGate2)
    const planTouchesJira = plan.create.length > 0 || plan.update.length > 0 || plan.retire.length > 0
    if (planTouchesJira && !changed && !hasDecision('approveMatrix', options)) {
      printQaCheckpointSummary({
        featureId,
        qaJson: qaMatrixForGate2,
        plan,
        title: 'TCs pendientes en Jira',
      })
      const applyTcs = await askConfirm('approveMatrix', {
        message: 'Hay TCs pendientes en Jira: ¿aplico los cambios?',
        options,
        flag: '--approve-matrix',
        promptDefault: true,
        checkpoint: {
          artifact: `progress/${featureId}/qa_matrix.md`,
          summary: matrixSummary(qaMatrixForGate2, plan),
        },
      })
      if (!applyTcs) process.exit(0)
    }

    if (changed) {
      console.log(chalk.yellow('\n  La QA matrix o su suite Playwright cambiaron desde la última aprobación.'))
      const previousTests = approvalState.approval?.tests
      if (previousTests) {
        const delta = matrixDelta(previousTests, qaMatrixForGate2)
        console.log(chalk.gray(`  Delta: ${formatMatrixDelta(delta)}`))
      }
      printQaCheckpointSummary({
        featureId,
        qaJson: qaMatrixForGate2,
        plan,
        title: 'QA Matrix — re-aprobación (Gate 2)',
        history: durationHistory,
        execution: harness?.qa?.execution,
      })
      const approved = await askConfirm('approveMatrix', {
        message: 'La matriz cambió: ¿re-apruebas y reconcilio los TCs en Jira?',
        options,
        flag: '--approve-matrix',
        promptDefault: true,
        checkpoint: {
          artifact: `progress/${featureId}/qa_matrix.md`,
          summary: matrixSummary(qaMatrixForGate2, plan),
        },
      })
      if (!approved) {
        console.log(chalk.yellow('\nRevisa progress/qa_matrix.json y re-corre cuando esté listo.\n'))
        process.exit(0)
      }
    }

    if (totalTests > 0) {
      if (plan.create.length || plan.update.length || plan.retire.length || plan.manualOrphans.length) {
        try {
          const applied = await applyReconciliation(plan, {
            matrix: qaMatrixForGate2,
            parentTicketId: featureId,
            featureId,
            cwd,
          })
          await writeOutput('qa', featureId, applied.matrix, cwd)

          for (const tc of applied.created) {
            try {
              await updateTestCaseStatus(
                tc.id,
                tc.category === 'automated' ? 'In Progress' : 'Ready for Testing'
              )
            } catch { /* best-effort */ }
          }
          for (const retired of applied.retired) {
            const suffix = retired.errors?.length
              ? ` — avisos: ${retired.errors.join('; ')}`
              : ''
            console.log(chalk.yellow(`  ○ Retirado ${retired.id} ${retired.summary ?? ''}${suffix}`))
          }
          if (applied.manualOrphans.length > 0) {
            console.log(chalk.yellow(
              `  ⚠ TCs manuales fuera de la matriz (no se tocan): ` +
              applied.manualOrphans.map(tc => `${tc.id} ${tc.summary}`).join(', ')
            ))
          }
          if (applied.missing.length > 0) {
            displayGateFailure('tests', [
              `No se pudo mapear jira_test_case_id para: ${applied.missing.join(', ')}.`,
            ])
            process.exit(1)
          }
          if (!postImplMatrix && (plan.create.length || plan.update.length)) {
            console.log(chalk.yellow(
              '  ⚠ La matriz cambió: actualiza impl.json con los IDs de qa_matrix.json. ' +
              'Si el gate lo pide, re-corre el programador.'
            ))
          }
          await writeMatrixApproval(featureId, applied.matrix, cwd, {
            mode: hasInteractiveTTY() ? 'interactive' : 'non-interactive',
            playwright_hash: currentPlaywrightHash,
          })
        } catch (err) {
          displayGateFailure('tests', [
            `No se pudieron reconciliar los test cases en Jira: ${err.message}`,
          ])
          process.exit(1)
        }
      } else if (changed) {
        // Cambió solo el check/orden: no hay TCs que tocar, pero la
        // aprobación debe quedar registrada para Gate 3.
        await writeMatrixApproval(featureId, qaMatrixForGate2, cwd, {
          mode: hasInteractiveTTY() ? 'interactive' : 'non-interactive',
          playwright_hash: currentPlaywrightHash,
        })
      }
    }
  }

  if (await pathExists(join(cwd, 'progress', featureId, 'qa_matrix.json'))) {
    await syncQaMatrixMarkdown(featureId, cwd)
  }
  const result = await checkTestsGate(featureId, cwd, {
      contractMode: harness?.qa?.acceptance_contract ?? 'legacy',
      execution: harness?.qa?.execution ?? null,
      postImplMatrix,
    })
  if (!result.passed) {
    // Matriz vacía (ticket no-código): solo continúa con exención humana
    // explícita + motivo en el historial. Sin humano no hay exención.
    if (result.emptyMatrix) {
      const exemptChosen = hasDecision('exemptTests', options)
      if (!exemptChosen && isNonInteractive(options)) {
        console.log(chalk.yellow(
          '\n  Matriz sin tests: la exención requiere una decisión explícita.\n' +
          '  Re-corre con: --non-interactive --exempt-tests --exempt-reason "<motivo>"\n'
        ))
        displayGateFailure('tests', result.errors)
        process.exit(1)
      }
      console.log(chalk.yellow(`\n  ○ QA matrix sin tests para ${featureId} (ticket no-código: documentación o similar).`))
      const exempt = await askConfirm('exemptTests', {
        message: '¿Eximir este ticket de tests? (queda registrado con tu motivo)',
        options,
        flag: '--exempt-tests',
        promptDefault: false,
        checkpoint: {
          artifact: `progress/${featureId}/qa_matrix.json`,
          summary: 'La matriz no tiene tests; la exención requiere confirmación humana.',
        },
      })
      if (!exempt) {
        console.log(chalk.yellow('\nDefine tests en la matriz o exime con motivo, y re-corre: harness approve tests\n'))
        process.exit(0)
      }
      const reason = await askInput('exemptReason', {
        message: 'Motivo de la exención:',
        options,
        flag: '--exempt-reason <texto>',
        validate: v => v.trim().length > 0 || 'Obligatorio',
        checkpoint: {
          artifact: `progress/${featureId}/qa_matrix.json`,
          summary: 'Motivo obligatorio para registrar la exención.',
        },
      })
      await appendHistory(
        `[harness approve tests] Gate 2 exento (sin tests) | ${featureId} | motivo: ${reason.trim()} | ` +
        `${new Date().toISOString()} | ${process.env.USER ?? process.env.USERNAME ?? 'unknown'}`,
        cwd
      )
      console.log(chalk.green(`\n  ✓ Exención registrada — continúa a review sin validación máquina\n`))
      if (qaMatrixForGate2) {
        try {
          const linked = await getLinkedTestCases(featureId)
          const plan = reconcileTestCases(qaMatrixForGate2, linked)
          if (plan.retire.length > 0) {
            const applied = await applyReconciliation(plan, {
              matrix: qaMatrixForGate2,
              parentTicketId: featureId,
              featureId,
              cwd,
            })
            await writeOutput('qa', featureId, applied.matrix, cwd)
            for (const retired of applied.retired) {
              console.log(chalk.yellow(`  ○ Retirado ${retired.id} ${retired.summary ?? ''}`))
            }
          }
        } catch (err) {
          console.log(chalk.yellow(`  ⚠ No se pudieron retirar TCs huérfanos: ${err.message}`))
        } finally {
          await writeMatrixApproval(featureId, qaMatrixForGate2, cwd, {
            exemption: {
              reason: reason.trim(),
              approved_by: process.env.USER ?? process.env.USERNAME ?? 'unknown',
              approved_at: new Date().toISOString(),
            },
            playwright_hash: currentPlaywrightHash,
          })
        }
      }
    } else {
      await recordGateFailure(featureId, 'tests', { errors: result.errors }, cwd).catch(() => {})
      displayGateFailure('tests', result.errors)
      process.exit(1)
    }
  }
  for (const warning of result.warnings ?? []) {
    console.log(chalk.yellow(`  ⚠ ${warning}`))
  }

  // HC-14: el review va ANTES de Gate 2. Si falta o es más viejo que el
  // impl.json revisado, se detiene aquí; el agente reviewer corrige y el
  // comando se re-invoca. Así un finding no obliga a re-ejecutar checks ya
  // verdes: solo se revisa y luego se corre el impacto.
  if (!await reviewIsCurrent(featureId, cwd)) {
    await writeReviewHandoff(featureId, cwd)
    console.log(chalk.cyan('\n→ Review pendiente antes de Gate 2: instrucciones en progress/current.md'))
    console.log(chalk.cyan('  Ejecuta el agente reviewer y re-corre: harness approve tests ' + featureId + '\n'))
    printPendingCheckpoint({
      ticketId: featureId,
      reason: 'review_pending',
      decision: 'reviewer',
      artifact: `progress/${featureId}/review.json`,
    })
    process.exitCode = 2
    return
  }
  await stampReviewScopeHash(featureId, cwd)
  console.log(chalk.gray('  ○ Review vigente — continúo a la etapa QA y Gate 2'))

  // Gate 2 es la última instancia de decisión de core/docs.
  if (!await enforceContracts(featureId, cwd, harness, { gate: 'tests', final: true })) return

  // R22.4 — detectar nuevas integraciones en approve tests
  const discoverySummaryT = await readDiscoverySummary(featureId, cwd).catch(() => null)
  if (discoverySummaryT) await checkNewIntegrations(discoverySummaryT, cwd)

  // Tests Playwright + n8n + test_command con retry loop automático
  const { harness: harnessForTests, mcp: mcpForTests } = await loadConfig(cwd)
  const { environmentFingerprint } = await import('../qa/environment.js')
  const environmentHash = environmentFingerprint({
    config: harnessForTests, env: process.env,
  }).hash
  // Aviso pre-run: un JWT expirado/por expirar no se descubre recién cuando el
  // gate falla. Los tokens opacos y ausentes no generan aviso aquí.
  try {
    const { analyzeToken, tokenExpiryWarning } = await import('../auth/tokenDiagnostics.js')
    const { resolveQaEnvironmentMulti } = await import('../qa/environment.js')
    const qaEnv = resolveQaEnvironmentMulti({ config: harnessForTests, env: process.env })
    const tokenNames = new Set()
    for (const cred of qaEnv.values?.credentials ?? []) {
      if (cred?.name) tokenNames.add(String(cred.name))
    }
    const tokenEnv = String(qaEnv.values?.token_env ?? '').trim()
    if (tokenEnv) tokenNames.add(tokenEnv)
    const discoveryForTokens = await readDiscoverySummary(featureId, cwd).catch(() => null)
    for (const cred of discoveryForTokens?.environment?.credentials ?? []) {
      if (cred?.name) tokenNames.add(String(cred.name))
    }
    const candidates = [
      ['Token Jira', mcpForTests?.jira?.token],
      ...[...tokenNames].map(name => [`Token QA (${name})`, process.env[name]]),
    ]
    for (const [label, token] of candidates) {
      const warning = tokenExpiryWarning(label, analyzeToken(token))
      if (warning) console.log(chalk.yellow(`  ⚠ ${warning}`))
    }
  } catch { /* el diagnóstico es best-effort y no bloquea */ }
  const n8nWorkflowsForTests = harnessForTests.integrations?.n8n?.workflows ?? []

  const qaMatrixEarly = await readOutput('qa', featureId, cwd).catch(() => null)
  // F7.4: resolver el runner con detección conectada (config/perfil/detectado).
  const runnerProfile = await readProfile(cwd).catch(() => null)
  const detectedRunner = await detectRunner({ cwd, config: harnessForTests }).catch(() => null)
  const gateRunner = resolveRunner({
    config: harnessForTests,
    profile: runnerProfile,
    fallback: detectedRunner?.chosen ?? {},
  })
  const testCmdForGate = await loadProjectTestCommand({
    flag: options.testCommand,
    config: gateRunner.command,
    cwd,
    ticketId: featureId,
  })
  const hasPlaywright = await (async () => {
    // pathExists ya importado en top-level
    return pathExists(join(cwd, 'progress', featureId, 'playwright'))
  })()
  const projectCmdIsPlaywright = testCmdForGate
    ? await isPlaywrightTestCommand(testCmdForGate, cwd)
    : false
  const skipForeignPlaywright = projectCmdIsPlaywright && !hasPlaywright
  const effectiveTestCmd = skipForeignPlaywright ? '' : testCmdForGate
  const hasTestCmd = Boolean(effectiveTestCmd)
  if (skipForeignPlaywright) {
    console.log(chalk.gray(
      '  ○ El test command del proyecto ejecuta Playwright, pero este ticket no tiene suite; ' +
      'se omite para no correr la suite de otro ticket.'
    ))
  }
  // Checks por test de la matriz: si alguno trae `check`, hay verificación
  // máquina aunque no haya Playwright/n8n/test_command.
  const matrixAllEarly = [...(qaMatrixEarly?.automated_tests ?? []), ...(qaMatrixEarly?.manual_tests ?? [])]
  const hasMatrixChecks = matrixAllEarly.some(hasMatrixCheck)
  // Una corrida de `approve tests` = un gate_run_id para todas sus entradas.
  const gateRunId = newGateRunId('tests')

  // Etapa QA (HC-13): valida el contrato de los checks antes de ejecutar Gate 2.
  // La corrida es única por gate: Gate 2 consume estos resultados y no los repite.
  // Se aplica la misma selección por impacto que usará Gate 2.
  let qaImpactFiles = null
  if (hasMatrixChecks && options.full !== true) {
    const implForQaImpact = await readOutput('implementer', featureId, cwd).catch(() => null)
      ?? await readOutput('programador', featureId, cwd).catch(() => null)
    qaImpactFiles = await changedFilesForImpact(cwd, null, {
      declaredOnly: true,
      filesModified: implForQaImpact?.files_modified ?? [],
    }).catch(() => null)
  }
  let qaEvidence = new Map()
  // Matriz provisional: Gate 2 exige que los checks dinámicos pendientes de
  // Gate 1 tengan probe aprobado o probe_plan antes de ejecutar.
  {
    const docsGate = (await readTicketState(featureId, cwd).catch(() => null))?.gates?.docs ?? {}
    const provisional = Array.isArray(docsGate.provisional_probe_checks) ? docsGate.provisional_probe_checks : []
    if (provisional.length > 0 && qaMatrixEarly) {
      const { readExecutions } = await import('../qa/executionLedger.js')
      const executions = await readExecutions(featureId, cwd).catch(() => [])
      const passedProbeCommands = new Set(
        executions
          .filter(entry => entry.phase === 'pre-impl' && entry.status === 'passed' && entry.command)
          .map(entry => entry.command)
      )
      const pending = []
      for (const item of provisional) {
        const test = (qaMatrixEarly.automated_tests ?? []).find(t => String(t?.name ?? '') === String(item?.name ?? ''))
        const hasPlanText = Boolean(String(test?.probe_plan ?? '').trim())
        const hasPlan = hasPlanText && probePlanIssues(test, { type: inferCheckType(test) }).length === 0
        const hasProbe = Boolean(item?.command && passedProbeCommands.has(item.command))
        if (!hasPlan && !hasProbe) pending.push(item)
      }
      if (pending.length > 0) {
        console.log(chalk.yellow('\n  Gate 2 bloqueado: matriz provisional sin certificar probes/planes:'))
        for (const item of pending) {
          console.log(chalk.yellow(`    - ${item.name} [${item.kind}]${item.command ? `: ${item.command}` : ''}`))
        }
        console.log(chalk.cyan(
          '\n  Corre `harness qa-validate --probe`, declara `probe_plan`, o re-aprueba la matriz; luego re-corre Gate 2.\n'
        ))
        process.exit(1)
      }
      await updateTicketState(featureId, {
        gates: { docs: { provisional_probe_checks: [], provisional_certified_at: new Date().toISOString() } },
      }, cwd).catch(() => {})
    }
  }
  if (hasMatrixChecks) {
    const { validateQaChecks } = await import('../qa/qaValidation.js')
    // Gate 2 produce evidencia fresca para su propio gate_run_id. La etapa QA
    // y la matriz comparten esa evidencia; no se ejecuta dos veces.
    const qaPolicy = resolveQaReusePolicy({ surface: 'gate', options })
    const validation = await validateQaChecks(qaMatrixEarly, cwd, {
      featureId,
      gateRunId,
      reuse: qaPolicy.reuse,
      force: qaPolicy.force,
      changedFiles: qaImpactFiles,
      full: options.full === true,
      execution: harnessForTests.qa?.execution ?? null,
      shell: harnessForTests.qa?.shell ?? null,
      recordHistory: true,
      environmentHash,
    })
    const evidenceMatchesGate = !validation.gate_run_id || validation.gate_run_id === gateRunId
    if (!evidenceMatchesGate) {
      console.log(chalk.yellow(
        `  ⚠ Evidencia QA de otro gate_run_id (${validation.gate_run_id}); no se consume en este gate.`
      ))
    }
    qaEvidence = evidenceMatchesGate
      ? new Map(Object.entries(validation.check_evidence ?? {}))
      : new Map()
    if ((validation.check_defects ?? 0) > 0) {
      console.log(chalk.red('\n  ✗ Etapa QA: defectos de contrato de check (no del producto).'))
      for (const issue of validation.issues ?? []) {
        const where = issue.file
          ? ` [${issue.file}${issue.line ? `:${issue.line}` : ''}${issue.column ? `:${issue.column}` : ''}]`
          : (issue.line ? ` [línea ${issue.line}]` : '')
        console.log(chalk.yellow(`    - ${issue.check ?? 'check'}${where}: ${issue.error ?? 'error'}`))
      }
      console.log(chalk.yellow(
        '\n  Corrige progress/' + featureId + '/qa_matrix.json (check/expected/cleanup), ' +
        're-aprueba si cambió y re-corre: harness approve tests ' + featureId + '\n'
      ))
      process.exit(1)
    }
    console.log(chalk.gray(
      `  ✓ Etapa QA: contrato de checks válido ` +
      `(${validation.product_pending ?? 0} pendiente(s) de producto, ${validation.not_run ?? 0} not_run` +
      `${validation.deferred_count ? `, ${validation.deferred_count} diferido(s) a la suite` : ''}` +
      `${validation.budget_exceeded ? ', presupuesto agotado' : ''})`
    ))
    if (validation.budget_exceeded) {
      console.log(chalk.yellow(
        '\n  ⏸ Etapa QA sin presupuesto: hay checks que no se ejecutaron. ' +
        'Ajusta qa.execution.gate_budget_ms/block_budget_ms, acota el alcance o declara timeout_ms.\n'
      ))
      process.exit(1)
    }
  }

  // Gate 1 ya creó los TCs y anotó qa_matrix.json con su ID. Gate 2 solo
  // ejecuta la máquina y marca los TCs; no crea ni hidrata IDs.
  const {
    readQaValidation,
    instrumentSuspectCommands,
    probeSuspectCommands,
    probeSuspectNotice,
  } = await import('../qa/qaValidation.js')
  const qaValidationArtifact = await readQaValidation(featureId, cwd).catch(() => null)
  const instrumentCommands = [...new Set([
    ...instrumentSuspectCommands(qaValidationArtifact),
    ...await probeSuspectCommands(featureId, cwd).catch(() => []),
  ])]
  const probeNotice = probeSuspectNotice({
    commands: instrumentCommands,
    artifact: qaValidationArtifact,
  })
  if (probeNotice) {
    const paint = probeNotice.tone === 'warn' ? chalk.yellow : chalk.gray
    console.log(paint(`  ${probeNotice.tone === 'warn' ? '⚠' : '○'} ${probeNotice.text}`))
  }
  if (hasPlaywright || n8nWorkflowsForTests.length || hasTestCmd || hasMatrixChecks) {
    const runFullChecks = options.full === true
    let impactFiles = null
    if (!runFullChecks) {
      const implForImpact = await readOutput('implementer', featureId, cwd).catch(() => null)
        ?? await readOutput('programador', featureId, cwd).catch(() => null)
      impactFiles = await changedFilesForImpact(cwd, null, {
        declaredOnly: true,
        filesModified: implForImpact?.files_modified ?? [],
      }).catch(() => null)
      if (impactFiles !== null) {
        console.log(chalk.gray(`  [impact] ${impactFiles.length} archivo(s) declarado(s) por el ticket`))
      }
    }
    let retryOnlyNames = null
    let gateExecutionCount = 0
    const passedSoFar = new Set()
    const resumeNames = []
    let testFingerprints = new Map()
    let implHashForRun = null
    let codeHashForRun = null
    if (hasMatrixChecks) {
      const { buildTestFingerprints } = await import('../qa/checkInputHash.js')
      testFingerprints = await buildTestFingerprints(qaMatrixEarly, featureId, cwd).catch(() => new Map())
      implHashForRun = await implReviewHash(featureId, cwd).catch(() => null)
      codeHashForRun = await codeHashForTicket(featureId, cwd).catch(() => null)
    }
    if (hasMatrixChecks && options.full !== true) {
      const latest = await latestExecutions(featureId, cwd).catch(() => new Map())
      const testsState = await readTicketState(featureId, cwd).catch(() => null)
      const legacy = testsState?.gates?.tests?.executions ?? {}
      const seen = new Set()
      for (const [name, currentHash] of testFingerprints.entries()) {
        const test = (qaMatrixEarly?.automated_tests ?? []).find(item => item?.name === name)
        // Static: code_hash alcanza. live/mutates: inputs explícitos o derivados
        // del artifact/impl + environment_hash; run_once sin attestation exige hash.
        if (!isReuseEligible(test, {
          codeHash: codeHashForRun,
          derivedInputs: Boolean(currentHash),
          environmentHash,
        })) continue
        const entry = latest.get(name)
        const live = ['live-db', 'live-api', 'live-ui'].includes(test?.type) ||
          test?.mutates === true || test?.requires_clean === true
        const requireEnvironmentHash = live ||
          (test?.run_once === true && !test?.attestation_expires_at)
        if (executionReusable(entry, {
          inputHash: currentHash,
          codeHash: codeHashForRun,
          environmentHash,
          requireEnvironmentHash,
        })) {
          resumeNames.push(name)
          seen.add(name)
          continue
        }
        const old = legacy?.[name]
        if (options.resume === true && old?.status === 'passed' && currentHash &&
          old.input_hash === currentHash && (!codeHashForRun || old.code_hash === codeHashForRun)) {
          resumeNames.push(name)
        }
      }
      if (resumeNames.length > 0) {
        console.log(chalk.gray(`  ○ Reuso: ${resumeNames.length} matrix check(s) verdes con input/code sin cambios`))
      }
    }

    // Quality no es aceptación: se ejecuta aparte, no crea TCs y solo bloquea
    // si el CI lo marca required o el proyecto lo declara. Se corre una vez por
    // gate, no por check. Blocking se deriva de CI (M20.2).
    const { readCiChecks, computeCiConfigHash } = await import('../qa/ciAdapter.js')
    const ciResult = await readCiChecks({ cwd }).catch(() => ({ status: 'unavailable', checks: [] }))
    if (ciResult.status === 'no_token') {
      console.log(chalk.gray('  ○ CI: sin token de branch protection — quality quedará advisory.'))
    }
    const qualityChecks = mapQualityChecks({ ciChecks: ciResult.checks, config: harnessForTests })
    const ciHash = await computeCiConfigHash(cwd).catch(() => null)
    const qualityResult = await runQualityChecks(qualityChecks, cwd, {
      changedFiles: impactFiles,
      env: { ...process.env, HARNESS_TICKET: featureId },
      featureId,
      implHash: implHashForRun,
      ciConfigHash: ciHash,
      reuse: harnessForTests.qa?.quality_reuse === 'repo' ? 'repo' : 'ticket',
      gateRunId,
    }).catch(() => ({ results: [], blockingFailures: 0 }))
    if (qualityResult.results.length > 0) {
      console.log(chalk.gray('\n  Quality checks:'))
      for (const line of formatQualityChecks(qualityResult)) console.log(chalk.gray(line))
      console.log()
    }
    if ((qualityResult.blockingFailures ?? 0) > 0) {
      displayGateFailure('tests', [
        `${qualityResult.blockingFailures} quality check(s) blocking fallaron.`,
        'Corrige el código o ajusta la política en harness.config.json → qa.quality.',
      ])
      process.exit(1)
    }

    const preexecuted = new Set()
    const suiteResults = new Map()
    let suiteInfo = null
    let suiteRan = false
    let suiteAttempts = 0

    loopResult = await retryLoop(async () => {
      gateExecutionCount++
      // En retry, el agente pudo cambiar archivos después del primer intento.
      // Se recalcula el impacto para que `failed ∩ changed` use datos frescos.
      if (gateExecutionCount > 1 && !runFullChecks) {
        const implForImpactRetry = await readOutput('implementer', featureId, cwd).catch(() => null)
          ?? await readOutput('programador', featureId, cwd).catch(() => null)
        impactFiles = await changedFilesForImpact(cwd, null, {
          declaredOnly: true,
          filesModified: implForImpactRetry?.files_modified ?? [],
        }).catch(() => impactFiles)
      }
      let failed = 0
      let environmentBlocked = false
      let infraError = false
      let failureKind = null
      let notRun = []
      let checkDefects = 0
      const errors = []
      const issues = []
      const failedTests = []
      const passedNames = []

      // Playwright. El parser ya convierte exitCode ≠ 0 / errors / cero specs
      // en failed > 0, pero se comprueba también aquí: un runner que devuelva
      // exitCode roto sin failed no debe pasar el gate.
      if (hasPlaywright) {
        const headless = options.headed !== true
        const retrySuite = suiteRan && Array.isArray(retryOnlyNames) && retryOnlyNames.length > 0
        const grep = retrySuite ? buildPlaywrightGrep(retryOnlyNames) : null
        const testDir = join(cwd, 'progress', featureId, 'playwright')
        const args = buildPlaywrightArgs(testDir, headless, cwd, grep)
        if (!suiteInfo) suiteInfo = parseRunnerCommand(['npx', ...buildPlaywrightArgs(testDir, headless, cwd)].join(' '))
        const pw = await runPlaywrightTests(featureId, { headless, grep }, cwd)
        suiteRan = true
        suiteAttempts++
        if (!pw.skipped) {
          const pwFailed = (pw.failed ?? 0) > 0 || (pw.exitCode ?? 0) !== 0
          passedNames.push(...(pw.tests ?? []).filter(t => t.status === 'passed').map(t => t.name))
          if (pwFailed) {
            const count = Math.max(pw.failed ?? 0, 1)
            failed += count
            errors.push(`Playwright: ${count} test(s) fallaron` +
              (pw.error ? ` (${pw.error})` : ''))
            failedTests.push(...(pw.tests ?? []).filter(t => t.status === 'failed'))
          } else {
            preexecuted.add(checkCommandKey(['npx', ...args].join(' '), null))
          }
        }
        for (const test of pw.tests ?? []) {
          if (test?.name) suiteResults.set(test.name, { name: test.name, status: test.status })
        }
      }

      // n8n
      for (const wfId of n8nWorkflowsForTests) {
        try {
          const result = await testWorkflow(wfId, {}, mcpForTests)
          if (result.triggered === false) {
            // Sin ejecución nueva en 60s (manual/schedule): no es fallo —
            // requiere validación manual, no bloquea el gate
            console.log(chalk.yellow(`  ⚠ n8n ${wfId}: sin ejecución nueva — validar manualmente en n8n`))
            continue
          }
          if (!result.passed) {
            failed++
            errors.push(`n8n workflow ${wfId}: ${result.status}`)
            failedTests.push({ name: `Workflow ${wfId}`, error: result.status })
          }
        } catch (err) {
          errors.push(`n8n ${wfId}: ${err.message}`)
          failed++
        }
      }

      // test_command del proyecto (misma puerta que Playwright/n8n)
      const testCmd = effectiveTestCmd
      if (testCmd) {
        const { runShellCommand } = await import('../qa/shell.js')
        const { measureTimeoutForCommand, appendTimeoutSample } = await import('../qa/timeouts.js')
        const { suiteRunId } = await import('../qa/suiteResults.js')
        // Timeout medido (M2.3): el explícito gana; si no hay, se usa la muestra
        // global por comando. Nunca se inventa un número.
        const runnerCfg = gateRunner
        let suiteTimeoutMs = runnerCfg.timeout_ms ?? null
        if (suiteTimeoutMs == null) {
          suiteTimeoutMs = (await measureTimeoutForCommand(cwd, testCmd)).timeout_ms
        }
        const suiteStartedAt = new Date().toISOString()
        const res = await runShellCommand(testCmd, cwd, suiteTimeoutMs, {
          ...process.env,
          HARNESS_TICKET: featureId,
        })
        const suiteStatus = res.timedOut ? 'timeout' : (res.code === 0 ? 'passed' : 'failed')
        // Best-effort: alimenta el medidor de timeout y el ledger de suite.
        try {
          await appendTimeoutSample(cwd, { command: testCmd, duration_ms: res.duration_ms, status: suiteStatus, at: suiteStartedAt })
          await appendExecution(featureId, {
            kind: 'suite',
            gate_run_id: gateRunId,
            suite_run_id: suiteRunId({ ticket: featureId, command: testCmd, startedAt: suiteStartedAt, implHash: null }),
            phase: 'gate',
            source: 'gate2',
            status: suiteStatus,
            duration_ms: res.duration_ms,
            command: testCmd,
            certifiable: suiteStatus === 'passed',
          }, cwd)
        } catch { /* el ledger no debe romper el gate */ }
        if (res.code !== 0) {
          failed++
          environmentBlocked ||= res.environmentBlocked === true
          infraError ||= res.infraError === true
          failureKind = res.failureKind ?? failureKind
          errors.push(
            `test_command falló (código ${res.code}): ${testCmd}. ` +
            'Acotá el comando al ticket con --test-command o qa.test_command usando ${TICKET}.'
          )
          failedTests.push({ name: testCmd, error: res.output.slice(-500), kind: 'test_command' })
        }
        const resultFile = String(runnerCfg.result_file ?? '').trim()
        if (resultFile) {
          try {
            const { readSuiteResults } = await import('../qa/suiteResults.js')
            const parsed = await readSuiteResults({
              cwd,
              file: resultFile,
              format: runnerCfg.result_format ?? 'junit',
              startedAt: suiteStartedAt,
              ticket: featureId,
              command: testCmd,
            })
            if (!parsed.fresh) {
              console.log(chalk.yellow(`  ⚠ Resultado de suite viejo (${resultFile}): no certifica.`))
            }
            for (const t of parsed.tests) suiteResults.set(t.name, { name: t.name, status: t.status })
          } catch { /* el check test_result lo reportará como defecto si falta */ }
        }
      }

      // Checks por test de la matriz (QA los define, el CLI los ejecuta:
      // exit ≠ 0 = fail). Misma fusión que Playwright/test_command.
      if (qaMatrixEarly) {
        const { runMatrixChecks } = await import('../qa/matrixChecks.js')
        const runMatrix = () => runMatrixChecks(qaMatrixEarly, cwd, {
          changedFiles: impactFiles,
          full: runFullChecks,
          onlyNames: retryOnlyNames,
          includeTicketArtifacts: harnessForTests.qa?.impact?.include_ticket_artifacts === true,
          ticketId: featureId,
          preexecuted: [...preexecuted],
          // Evidencia de la etapa QA del MISMO gate_run_id. En retry no se
          // consume: los fallidos deben volver a correr.
          evidence: gateExecutionCount === 1 ? qaEvidence : null,
          requireEvidenceRunId: gateRunId,
          ledgerSkips: resumeNames,
          gateRunId,
          execution: harnessForTests.qa?.execution ?? null,
          recordHistory: true,
          instrumentSuspectCommands: instrumentCommands,
          suiteResults,
          suiteInfo,
          allowFailedReuse: suiteAttempts <= 1,
          env: { ...process.env, HARNESS_TICKET: featureId },
        })
        const mc = matrixHasExclusive(qaMatrixEarly)
          ? await withResourceLock(`matrix-${featureId}`, runMatrix, { cwd })
          : await runMatrix()
        if (mc.plan?.summary) {
          const summary = mc.plan.summary
          console.log(chalk.gray(
            `  [plan] ${summary.run} check(s) a ejecutar · ${summary.derived} derivado(s) · ` +
            `${summary.suite} suite(s) · gate ${gateRunId.split(':').slice(0, 2).join(':')}`
          ))
        }
        // Resultado por check persistido en state.json: un rerun no pierde
        // qué pasó y puede reintentar solo lo fallido/cambiado.
        for (const result of mc.results ?? []) {
          await recordCheckResult(featureId, 'tests', result.check, {
            status: result.status,
            checks: result.checks ?? [],
            error: result.error ?? null,
            reason: result.reason ?? null,
          }, cwd).catch(() => {})
          if (result.reused === true) continue
          const test = (qaMatrixEarly?.automated_tests ?? []).find(item => item?.name === result.check)
          const entries = testCheckEntries(test ?? {})
          await appendExecution(featureId, {
            kind: 'acceptance',
            test: result.check,
            gate_run_id: gateRunId,
            input_hash: testFingerprints.get(result.check) ?? null,
            impl_hash: implHashForRun,
            code_hash: codeHashForRun,
            phase: 'gate',
            source: 'gate2',
            certifiable: result.status === 'passed',
            mode: 'suite',
            command: entries.map(entry => entry.command).join(' && ') || null,
            timeout_ms: entries[0]?.timeout_ms ?? test?.timeout_ms ?? null,
            status: result.status,
            attempt: 1,
            output_tail: result.error ?? result.reason ?? '',
          }, cwd).catch(() => {})
        }
        if (retryOnlyNames === null && mc.skipped?.length > 0) {
          console.log(chalk.gray(`  ○ ${mc.skipped.length} check(s) omitidos por impacto (usa --full para todos)`))
        }
        const withCheck = mc.selected ?? []
        const failedCheck = new Set((mc.failedTests ?? []).map(t => t.name))
        const notRunCheck = new Set((mc.notRun ?? []).map(t => t.name))
        passedNames.push(...withCheck.filter(n => !failedCheck.has(n) && !notRunCheck.has(n)))
        notRun = mc.notRun ?? notRun
        if (mc.ranAny && mc.failed > 0) {
          failed += mc.failed
          environmentBlocked ||= mc.environmentBlocked === true
          infraError ||= mc.infraError === true
          failureKind = mc.failureKind ?? failureKind
          errors.push(...mc.errors)
          failedTests.push(...mc.failedTests)
        }
        checkDefects += mc.checkDefects ?? 0
        issues.push(...(mc.issues ?? []))
        const failedForRetry = (mc.failedTests ?? []).map(t => t.name)
        retryOnlyNames = failedForRetry.length > 0
          ? retryNamesForChanged({
              failedNames: failedForRetry,
              qaMatrix: qaMatrixEarly,
              changedFiles: impactFiles,
              full: runFullChecks,
            })
          : null
      }

      for (const name of passedNames) passedSoFar.add(name)
      return {
        passed: failed === 0 ? 1 : 0,
        failed,
        errors,
        failedTests,
        passedNames: [...passedSoFar],
        notRun,
        environmentBlocked,
        infraError,
        checkDefects,
        issues,
        failureKind: checkDefects > 0
          ? 'check_defect'
          : (environmentBlocked
            ? 'environment_blocked'
            : (infraError ? (failureKind ?? 'tool_timeout') : (failed > 0 ? 'test_failed' : 'ok'))),
        exitCode: failed === 0 ? 0 : 1,
      }
    }, featureId, cwd, {
      interactive: !isNonInteractive(options) && hasInteractiveTTY(),
      workerSpawned: false,
      gate: 'tests',
    })

    if (testFingerprints.size > 0) {
      const last = loopResult.lastOutput ?? {}
      const passed = new Set(last.passedNames ?? [])
      const failedNames = new Set((last.failedTests ?? []).map(t => t.name))
      const notRunNames = new Set((last.notRun ?? []).filter(n => n.kind !== 'budget_exceeded').map(n => n.name))
      const budgetNames = new Set((last.notRun ?? []).filter(n => n.kind === 'budget_exceeded').map(n => n.name))
      const executions = {}
      for (const test of matrixAllEarly) {
        const name = test?.name
        if (!name) continue
        const hash = testFingerprints.get(name)
        if (!hash) continue
        if (passed.has(name)) executions[name] = { input_hash: hash, code_hash: codeHashForRun, status: 'passed', checked_at: new Date().toISOString() }
        else if (failedNames.has(name)) executions[name] = { input_hash: hash, code_hash: codeHashForRun, status: 'failed', checked_at: new Date().toISOString() }
        else if (budgetNames.has(name)) executions[name] = { input_hash: hash, code_hash: codeHashForRun, status: 'budget_exceeded', checked_at: new Date().toISOString() }
        else if (notRunNames.has(name)) executions[name] = { input_hash: hash, code_hash: codeHashForRun, status: 'not_run', checked_at: new Date().toISOString() }
      }
      if (Object.keys(executions).length > 0) {
        await updateTicketState(featureId, { gates: { tests: { executions } } }, cwd).catch(() => {})
      }
    }

    if (loopResult.result !== RETRY_RESULT.CHECK_DEFECT && (loopResult.lastOutput?.checkDefects ?? 0) === 0) {
      await resolveDefectsByKind(featureId, 'check_defect', {
        cwd,
        resolvedBy: 'gate:tests',
        resolution: 'matrix_fixed',
      }).catch(() => {})
    }

    if (loopResult.result === RETRY_RESULT.CHECK_DEFECT) {
      console.log(chalk.red('\n  ✗ Gate 2 bloqueado: defecto en el contrato de un check.'))
      for (const issue of loopResult.lastOutput?.issues ?? []) {
        const where = issue.file
          ? ` [${issue.file}${issue.line ? `:${issue.line}` : ''}${issue.column ? `:${issue.column}` : ''}]`
          : (issue.line ? ` [línea ${issue.line}]` : '')
        console.log(chalk.yellow(`    - ${issue.check ?? 'check'}${where}: ${issue.error ?? 'error'}`))
      }
      console.log(chalk.yellow(
        '\n  No es un fallo del producto. Corrige la QA matrix (check/expected/cleanup), ' +
        're-aprueba si cambió y re-corre: harness approve tests ' + featureId + '\n'
      ))
      process.exit(1)
    }

    if (loopResult.result === RETRY_RESULT.BUDGET_EXCEEDED) {
      const blocked = (loopResult.lastOutput?.notRun ?? [])
        .filter(item => item.kind === 'budget_exceeded')
      console.log(chalk.yellow(
        '\n  Gate 2 detenido por presupuesto de ejecución. No se marcan TCs ni se lanza agente.'
      ))
      for (const item of blocked) {
        console.log(chalk.yellow(`    - ${item.name}: ${item.reason}`))
      }
      console.log(chalk.yellow(
        '\n  Ajusta qa.execution.gate_budget_ms/block_budget_ms, acota el alcance con --affected/--full ' +
        'o declara timeout_ms en los checks.\n'
      ))
      process.exit(1)
    }

    if (loopResult.result === RETRY_RESULT.INFRA_BLOCKED) {
      console.log(chalk.yellow(
        '\n  Gate 2 bloqueado por entorno/herramienta. No se marcan TCs ni se lanza agente.\n'
      ))
      process.exit(1)
    }

    if (loopResult.result === RETRY_RESULT.NOT_RUN) {
      const notRun = loopResult.lastOutput?.notRun ?? []
      if (!options.acceptNotRun) {
        console.log(chalk.yellow('\n  Gate 2 bloqueado: hay checks que no se ejecutaron por precondición.'))
        for (const item of notRun) {
          console.log(chalk.yellow(`    - ${item.name}: ${item.reason}`))
        }
        console.log(chalk.yellow(
          '\n  No es un fallo del producto y no se lanza agente. ' +
          'Decide el estado o acepta la excepción con: --accept-not-run "<motivo>"\n'
        ))
        process.exit(1)
      }
      const reason = typeof options.acceptNotRun === 'string'
        ? options.acceptNotRun
        : 'excepción aceptada por el humano'
      await appendHistory(
        `[harness approve tests] NOT_RUN aceptado | ${featureId} | ${reason} | ` +
        notRun.map(item => `${item.name}: ${item.reason}`).join('; '),
        cwd
      )
      console.log(chalk.yellow(`\n  ⚠ Excepción not_run aceptada: ${reason}\n`))
    }

    // La máquina marca los automáticos que pasan (aunque otros fallen): cada
    // TC recibe su veredicto con evidencia en el mismo run. Sin transición
    // disponible se informa y queda pendiente (el merge sigue bloqueando).
    const passedNames = loopResult.lastOutput?.passedNames ?? []
    // Se aplica después del sello del gate: un crash no puede dejar TCs Done
    // sin aprobación.
    gate2Tcs = {
      passedNames,
      overallGreen: loopResult.result === RETRY_RESULT.PASSED,
      trustGlobal: options.trustGlobalTests === true,
    }

    // Gate 2 no puede declarar verde si el comando global no identifica los
    // tests del ticket. Sin nombres, un `npm test` de otra suite no acredita
    // nada. La excepción es explícita: --trust-global-tests.
    const automatedForEvidence = qaMatrixEarly?.automated_tests ?? []
    if (loopResult.result === RETRY_RESULT.PASSED &&
        automatedForEvidence.length > 0 &&
        options.trustGlobalTests !== true) {
      const evaluated = selectPassedAutomated(
        automatedForEvidence.map(t => t.name), passedNames, true, { trustGlobal: false })
      const missing = automatedForEvidence
        .map(t => t.name)
        .filter(name => !evaluated.includes(name))
      if (missing.length > 0) {
        console.log(chalk.red(
          `\n✗ Gate 2 no puede atribuir el verde a los tests del ticket. Faltan: ${missing.join(', ')}`
        ))
        console.log(chalk.yellow(
          '  Agrega `check` por test, un runner que reporte nombres, o una decisión explícita: --trust-global-tests\n'
        ))
        process.exit(1)
      }
    }

    if (loopResult.result === RETRY_RESULT.WAITING_FOR_AGENT) {
      console.log(chalk.yellow('\n  Corrige los tests y re-corre: harness approve tests\n'))
      process.exit(1)
    }

    if (loopResult.result === RETRY_RESULT.MAX_REACHED) {
      console.log(chalk.red('\n✗ Tests no pasaron después de 5 intentos.'))
      console.log(chalk.yellow('  Revisa el código manualmente y vuelve a ejecutar harness approve tests\n'))
      process.exit(1)
    }
    // RETRY_RESULT.PASSED → continúa
  }

  // Cruce impl↔matrix: los tests_run que el programador declara deben existir
  // en la matriz (caza resultados inventados). Aviso, no bloqueo: el verde
  // máquina + reviewer deciden; esto deja el rastro visible.
  const implForCheck = await readOutput('implementer', featureId, cwd)
    ?? await readOutput('programador', featureId, cwd)
  if (implForCheck?.tests_run?.length && qaMatrixEarly) {
    const { findOrphanTests } = await import('../qa/scaffold.js')
    const matrixAll = [...(qaMatrixEarly.automated_tests ?? []), ...(qaMatrixEarly.manual_tests ?? [])]
    const orphans = findOrphanTests(implForCheck.tests_run, matrixAll)
    if (orphans.length > 0) {
      console.log(chalk.yellow(`\n  ⚠ impl declara tests fuera de la matriz (posible invento): ${orphans.join(', ')}`))
      console.log(chalk.yellow(`    Revísalos antes de mergear.\n`))
    }
    const nonGreen = implForCheck.tests_run.filter(t => ['manual', 'not_run', 'blocked'].includes(t.status))
    if (nonGreen.length > 0) {
      console.log(chalk.yellow(
        `\n  ○ ${nonGreen.length} test(s) declarados como no verdes: ` +
        nonGreen.map(t => `${t.name} (${t.status}${t.reason ? `: ${t.reason}` : ''})`).join(', ')
      ))
      console.log(chalk.gray('    No cuentan como passed; requieren evidencia o decisión humana.\n'))
    }
  }

// Validar output del programador antes de pasar al reviewer
  const implValidation = await validateAgentOutput('programador', featureId, 0, cwd, { recordDefect: false })
  if (!implValidation.valid) {
    console.log(chalk.red('\n✗ Output del programador inválido:'))
    for (const err of implValidation.errors) console.log(chalk.red(`  ${err}`))
    console.log(chalk.yellow('\nCorrige el output y re-ejecuta: harness approve tests\n'))
    process.exit(1)
  }

  const currentFeatureT = await getByJiraId(featureId, cwd)
  const prevStatusT = currentFeatureT?.status ?? 'unknown'
  if (currentFeatureT?.status === 'spec_ready' || currentFeatureT?.status === 'paused') {
    await transition(featureId, 'in_progress', cwd)
  }
  await appendHistory(
    `[harness approve tests] Gate 2 aprobado | ${featureId} | ` +
    `prev: ${prevStatusT} → nuevo: in_progress | ` +
    `${new Date().toISOString()} | ${process.env.USER ?? process.env.USERNAME ?? 'unknown'}`,
    cwd
  )
  await resolveDefectsBefore(featureId, new Date().toISOString(), {
    cwd, gate: 'tests', kinds: ['product_failed', 'check_defect', 'not_run', 'environment_blocked'],
  }).catch(() => {})
  if (loopResult?.result === RETRY_RESULT.PASSED) {
    await resolveInstrumentSuspects(featureId, { resolution: 'revalidated' }, cwd).catch(() => {})
  }
  {
    const matrixForState = await readOutput('qa', featureId, cwd).catch(() => null)
    const matrixStateHash = matrixForState ? matrixHash(matrixForState) : null
    const { buildContractsSeal } = await import('../gates/contractsGate.js')
    const contracts = await buildContractsSeal(featureId, cwd, { harness: harnessForTests })
    try {
      await recordGateApproval(featureId, 'tests', {
        inputHash: matrixStateHash,
        extra: { matrix_hash: matrixStateHash, playwright_hash: currentPlaywrightHash, contracts },
      }, cwd)
    } catch (err) {
      console.log(chalk.red(`\n✗ No se pudo registrar el sello de Gate 2: ${err?.message ?? err}`))
      console.log(chalk.yellow('  La evidencia quedó persistida; re-corre `harness approve tests` para completar el cierre.\n'))
      process.exit(1)
    }
  }
  displayGateSuccess('tests')
  await updateCheckpoints('tests', cwd)
  if (gate2Tcs) {
    await markGate2Automated(featureId, qaMatrixEarly,
      gate2Tcs.passedNames,
      gate2Tcs.overallGreen, cwd,
      { trustGlobal: gate2Tcs.trustGlobal })
  }

  // HC-14: si el retry de Gate 2 cambió el código/impl, el review volvió a
  // quedar viejo. Se pide de nuevo sin repetir los checks que ya pasaron.
  if (!await reviewIsCurrent(featureId, cwd)) {
    await writeReviewHandoff(featureId, cwd)
    console.log(chalk.cyan('\n→ El review quedó obsoleto tras el fix; instrucciones en progress/current.md'))
    console.log(chalk.cyan('  Revisa y re-corre: harness approve tests ' + featureId + '\n'))
    printPendingCheckpoint({
      ticketId: featureId,
      reason: 'review_pending_after_fix',
      decision: 'reviewer',
      artifact: `progress/${featureId}/review.json`,
    })
    process.exitCode = 2
    return
  }

  await stampReviewScopeHash(featureId, cwd)
  // CLI-6: el review queda aprobado en el momento real (Gate 2), no recién en
  // el checkpoint de merge. recordGateApproval limpia failed_at/errors previos.
  await recordGateApproval(featureId, 'review', {}, cwd).catch((err) => {
    console.log(chalk.yellow(`  ? No se pudo registrar gates.review: ${err?.message ?? err}`))
  })

  // Review vigente: marcar review_done para que el state-machine no bloquee
  // el merge. No se re-ejecuta Gate 2 por un finding ya corregido.
  try {
    const { readList, writeList } = await import('../state/featureList.js')
    const features = await readList(cwd)
    const idx = features.findIndex(f => f.jira_id === featureId)
    if (idx !== -1 && !features[idx].review_done) {
      features[idx] = { ...features[idx], review_done: true }
      await writeList(features, cwd)
    }
  } catch { /* la proyección local no bloquea el gate */ }
}

// ─── Gate 3: Merge ────────────────────────────────────────────────────────────

// Construye el mismo plan que usará el commit scoped. Puro salvo las lecturas
// de estado; el llamador decide si lo usa solo para el resumen o para commitear.
async function buildCommitPlan(featureId, cwd, git) {
  const impl = await readOutput('implementer', featureId, cwd)
    ?? await readOutput('programador', featureId, cwd)
  const declaredFiles = Array.isArray(impl?.files_modified) ? impl.files_modified : []
  const ticketDir = join(cwd, 'progress', featureId)
  const boundary = await loadProjectBoundary(cwd).catch(() => null)
  const ignored = await gitIgnoredPaths(cwd, declaredFiles).catch(() => new Set())
  const changed = await changedPathsForTicket(cwd).catch(() => null)
  const scopedSet = computeScopedPaths({
    impl,
    ticketDir,
    cwd,
    boundary,
    ignored,
    ticketId: featureId,
    additionalPaths: changed?.committed ?? [],
  })
  const st = await git.status()
  // El arquitecto edita docs/architecture.md en la branch del ticket, pero no
  // necesariamente lo declara en impl.files_modified. Es un artefacto del
  // ticket y no debe quedar fuera del commit ni requerir un commit manual.
  const architecturePath = 'docs/architecture.md'
  const architectureDirty = st.files.some(file => String(file.path).replace(/\\/g, '/') === architecturePath)
  if (architectureDirty && !ignored.has(architecturePath) && !scopedSet.has(architecturePath)) {
    scopedSet.add(architecturePath)
  }
  // Scope documental unificado (B-11/B-13): docs declarados en doc_review o
  // doc_impact también son parte del commit/review del ticket.
  const declaredDocs = await declaredDocPaths(featureId, cwd).catch(() => [])
  for (const docPath of declaredDocs) {
    if (ignored.has(docPath)) continue
    if (isExcluded(docPath)) continue
    scopedSet.add(docPath)
  }
  const partition = partitionDirty(st.files.map(f => f.path), scopedSet, cwd, {
    boundary,
    ignored,
    ticketId: featureId,
  })
  const orphanDocs = orphanTaskDocs({
    unscopedDirty: partition.unscoped,
    tasksText: await readTasksText(featureId, cwd),
    declaredDocs,
  })
  return { impl, declaredFiles, declaredDocs, orphanDocs, ticketDir, boundary, ignored, scopedSet, st, ...partition }
}

async function approveMerge(featureId, harness, cwd, options = {}, closureCtx = {}) {
  // Snapshot/journal capturados por approveCommand antes de escribir timeline
  // o estado; se usan en el rollback transaccional del bookkeeping.
  const closureSnapshot = closureCtx?.closureSnapshot ?? null
  const closureJournalState = closureCtx?.closureJournalState ?? null
  // --yes solo aplica defaults seguros fuera de gates: traer main no es una
  // decisión de aprobación. --manual-done y --confirm-merge se leen del menú
  // de OpenCode, de flags explícitas o de la TTY interactiva.
  if (options.yes && options.pullFirst === undefined) options.pullFirst = true

  // Tag local pendiente: se crea en el commit del bump y se publica DESPUÉS
  // de empujar la base, para que el remoto apunte al commit correcto (A-19).
  let pendingTag = null
  let pendingTagSha = null
  let corePromotionCandidates = []
  let promotionDecision = null

  // ── Reconciliación de cierre (HC-01/HC-02) ────────────────────────────────
  // El estado local puede faltar o estar viejo (clon nuevo, limpieza, merge
  // manual). Antes de decidir nada, se cruza con GitHub y git. El remoto manda
  // para "ya mergeado"; nunca se crea otro PR si el anterior ya está mergeado.
  const { harness: harnessConfig, mcp } = await loadConfig(cwd)
  const githubToken = mcp.github?.token
  const githubReady = Boolean(githubToken && harnessConfig.project?.github_repo)
  if (githubReady) {
    const [owner, repo] = harnessConfig.project.github_repo.split('/')
    initGitHubClient(githubToken, owner, repo)
  }

  let priorMergeState = await readMergeState(featureId, cwd).catch(() => null)
  // A-21: el fetch ocurre ANTES de reconciliar, no después. Si el PR se mergeó
  // desde el último fetch, sin esto el CLI no lo vería en git. No se paga el
  // fetch cuando el cierre ya está completo (rerun idempotente).
  if (!closurePlan(priorMergeState).complete) {
    await ensureOriginBase(cwd, harnessConfig.project?.base_branch)
  }
  const remoteClosure = await reconcileClosureState(featureId, priorMergeState ?? {}, cwd, {
    findMergedPR: githubReady ? findMergedPR : null,
    baseBranch: harnessConfig.project?.base_branch,
  }).catch(() => ({ merged: false, pr: null, source: 'none', reason: 'error' }))
  if (!remoteClosure.merged && remoteClosure.reason === 'no-origin-ref') {
    console.log(chalk.yellow(
      `  ⚠ No pude verificar el merge: falta origin/${remoteClosure.base ?? harnessConfig.project?.base_branch ?? 'main'} local.`
    ))
    console.log(chalk.gray(
      `    git fetch origin ${remoteClosure.base ?? harnessConfig.project?.base_branch ?? 'main'}`
    ))
    console.log(chalk.gray('    o declará project.base_branch en harness.config.json'))
  }
  if (remoteClosure.merged && !closurePlan(priorMergeState).merged) {
    priorMergeState = applyRemoteMerge(priorMergeState ?? {}, { merged: true, pr: remoteClosure.pr }, {
      source: remoteClosure.source,
    })
    await writeMergeState(featureId, {
      merged: true,
      pr: remoteClosure.pr,
      closure_pending: true,
      reconciled_from: remoteClosure.source,
    }, cwd).catch(() => {})
    console.log(chalk.cyan(
      `  [cierre] ${featureId} ya estaba mergeado (${remoteClosure.source}) — reconstruyo el estado.`
    ))
  }

  const initialClosure = closurePlan(priorMergeState)
  const resumeClosure = options.resumeClosure === true || initialClosure.merged
  // El estado puede decir "completo" con un commit de bookkeeping pendiente.
  // Antes de responder "ya está cerrado", verificamos que no queden archivos
  // del ticket sin commitear.
  let closureComplete = initialClosure.complete
  if (closureComplete) {
    const evidence = await reconcileClosureState(featureId, priorMergeState ?? {}, cwd, {
      findMergedPR: githubReady ? findMergedPR : null,
      baseBranch: harnessConfig.project?.base_branch,
    }).catch(() => null)
    if (evidence && evidence.merged !== true) {
      closureComplete = false
      console.log(chalk.yellow(
        `\n  ? El cierre dice completo pero no hay merge verificable (${evidence.reason ?? 'sin evidencia'}).`
      ))
    }
    const pendingStatus = await simpleGit(cwd).status().catch(() => null)
    const pending = (pendingStatus?.files ?? [])
      .map(file => String(file.path).replace(/\\/g, '/'))
      .filter(path => path === 'feature_list.json' || path.startsWith(`progress/${featureId}/`))
    if (pending.length > 0) {
      closureComplete = false
      console.log(chalk.yellow(
        `\n  ? El cierre dice completo pero quedan ${pending.length} archivo(s) del ticket sin commitear.`
      ))
      console.log(chalk.gray('  Re-corre: harness approve merge --resume-closure ' + featureId + '\n'))
    }
  }
  if (closureComplete) {
    const earlyDiscovery = await readOutput('discovery', featureId, cwd).catch(() => null)
    const earlyReview = await readOutput('reviewer', featureId, cwd).catch(() => null)
    const earlyRelease = earlyReview?.release ?? earlyDiscovery?.release ?? null
    const canReleaseAfterClose = options.resumeClosure === true &&
      earlyRelease?.bump && earlyRelease.bump !== 'none'
    if (!canReleaseAfterClose) {
      console.log(chalk.green(`\n  ${closureMessage(priorMergeState, { featureId })}\n`))
      // La caché de Jira se refresca con una lectura real, nunca con el estado
      // local. Si no hay red/Jira, se deja la caché como estaba.
      try {
        const { readJiraStatus, cacheJiraStatus } = await import('../jira/transitions.js')
        const live = await readJiraStatus(featureId)
        await cacheJiraStatus(featureId, live, cwd)
      } catch { /* sin Jira: el cierre local sigue siendo válido */ }
      // La proyección local puede estar vieja: si el estado dice done, se alinea.
      const feat = await getByJiraId(featureId, cwd).catch(() => null)
      if (feat && feat.status !== 'done') {
        await transition(featureId, 'done', cwd).catch(() => {})
      }
      return
    }
    console.log(chalk.cyan('\n  Cierre completo; --resume-closure completa la release pendiente.\n'))
  }
  if (resumeClosure && !initialClosure.merged) {
    console.log(chalk.red(`\n✗ ${featureId} no tiene un merge registrado ni se encontró en GitHub/git.`))
    console.log(chalk.gray('  Corre el merge normal: harness approve merge ' + featureId + '\n'))
    process.exit(1)
  }
  if (resumeClosure) {
    console.log(chalk.cyan(`\n  ${closureMessage(priorMergeState, { featureId })}\n`))
  }

  // Política del proyecto (merge_policy): `pr` no cae nunca a merge local en
  // silencio; `local` no abre PR aunque haya token. Ausente = conducta
  // histórica, con aviso cuando el merge es local.
  const mergeMode = resolveMergeMode(harnessConfig.project ?? {}, { githubReady })
  if (!resumeClosure && mergeMode.mode === 'blocked') {
    console.log(chalk.red(`\n✗ ${mergeMode.reason}`))
    console.log(chalk.yellow(`  Configúralo con: ${mergeMode.action}`))
    console.log(chalk.gray('  El feature queda en in_progress — NO se marcó Done.\n'))
    process.exit(1)
  }
  const useGithub = mergeMode.mode === 'pr'
  if (!resumeClosure && mergeMode.warn) {
    console.log(chalk.yellow(`  ⚠ ${mergeMode.warn}`))
  }

  // La matriz debe ser la misma que se re-aprobó/re-ejecutó en Gate 2.
  // Gate 3 no reconcilia ni re-ejecuta tests: si cambió, se vuelve a Gate 2.
  const qaMatrixForMerge = await readOutput('qa', featureId, cwd).catch(() => null)
  if (qaMatrixForMerge) {
    const approvalState = await resolveMatrixApproval(featureId, qaMatrixForMerge, cwd)
    if (approvalState.healed) {
      console.log(chalk.cyan('  ↻ Aprobación de la matriz reconstruida desde state.json (el hash coincide)'))
    }
    if (approvalState.status === 'changed') {
      console.log(chalk.red('\n✖ La QA matrix cambió después de Gate 2.'))
      console.log(chalk.yellow(`  Re-corre el gate con decisión de OpenCode: harness approve tests ${featureId}`))
      console.log(chalk.gray('  Gate 3 no re-ejecuta tests ni reconcilia TCs por su cuenta.'))
      console.log(chalk.gray('  El feature queda en in_progress — NO se marcó Done.\n'))
      process.exit(1)
    }
    if (approvalState.status === 'missing') {
      console.log(chalk.red('\n✖ No hay registro de aprobación de la matriz para este ticket.'))
      console.log(chalk.gray('  No existe progress/<id>/qa_approval.json ni gates.qa.matrix_hash en state.json.'))
      console.log(chalk.yellow(`  Re-corre el gate: harness approve tests ${featureId}`))
      console.log(chalk.gray('  Gate 3 no re-ejecuta tests ni reconcilia TCs por su cuenta.'))
      console.log(chalk.gray('  El feature queda en in_progress — NO se marcó Done.\n'))
      process.exit(1)
    }
  }

  // True salvo que el pop del stash pre-checkout falle (entonces el árbol
  // puede traer marcadores y el bookkeeping se omite para no fosilizarlos).
  let preMainPopOk = true
  // Verificar que el feature esté in_progress (no paused) antes de proceder
  const featureForMerge = await getByJiraId(featureId, cwd)
  if (featureForMerge?.status === 'paused') {
    console.log(chalk.red(`\n✗ ${featureId} está paused. Ejecuta harness resume antes de approve merge.\n`))
    process.exit(1)
  }

  // Validar estado de gates previos (state machine). Self-healing: si el
  // output existe en disco y valida, se marca el flag en el acto en vez de
  // mandar al humano a re-correr docs/tests a mano. Solo se bloquea si el
  // output falta o es inválido.
  const { writeList: writeFeatureList } = await import('../state/featureList.js')
  async function ensureFlag(flag, role, missingMsg) {
    const feat = await getByJiraId(featureId, cwd)
    if (feat?.[flag]) return
    const v = await validateAgentOutput(role, featureId, 0, cwd, { recordDefect: false })
    if (v.valid) {
      const features = await readList(cwd)
      const idx = features.findIndex(f => f.jira_id === featureId)
      if (idx !== -1) {
        features[idx] = { ...features[idx], [flag]: true }
        await writeFeatureList(features, cwd)
        console.log(chalk.cyan(`  ○ ${flag} marcado desde output existente válido (${role})`))
        return
      }
    }
    console.log(chalk.red(`\n✗ ${missingMsg}`))
    for (const err of (v.errors ?? [])) console.log(chalk.red(`  ${err}`))
    process.exit(1)
  }
  if (!initialClosure.merged) {
    await ensureFlag('impl_done', 'programador',
      `Implementación no completada (impl_done=false). Ejecuta harness approve docs → approve tests primero.`)
    await ensureFlag('review_done', 'reviewer',
      `Review no completada (review_done=false). Ejecuta harness approve tests primero.`)
    // Backcompat: tickets legacy sin gates.review lo registran acá; en flujo
    // normal Gate 2 ya lo marcó y no se re-estampa.
    const stateForReviewGate = await readTicketState(featureId, cwd).catch(() => null)
    if (stateForReviewGate?.gates?.review?.status !== 'approved') {
      await recordGateApproval(featureId, 'review', {}, cwd).catch(() => {})
    }

    // R22.4 — detectar nuevas integraciones en approve merge
    const discoverySummaryM = await readDiscoverySummary(featureId, cwd).catch(() => null)
    if (discoverySummaryM) await checkNewIntegrations(discoverySummaryM, cwd)
    // 1. Validate all TCs passed
    // Merge no decide core/docs: solo verifica el sello de Gate 2.
    const { verifyContractsSeal } = await import('../gates/contractsGate.js')
    const seal = await verifyContractsSeal(featureId, cwd, { harness })
    if (!seal.ok) {
      displayGateFailure('merge', seal.errors)
      process.exit(1)
    }
    for (const warning of seal.warnings ?? []) console.log(chalk.yellow(`  ⚠ ${warning}`))

    const result = await checkMergeGate(featureId, featureId, cwd)
    if (!result.passed) {
      displayGateFailure('merge', result.errors)
      process.exit(1)
    }
  }

  // 2. Show code diff
  const git = simpleGit(cwd)
  let baseBranch = harness.project?.base_branch || 'main'
  try {
    baseBranch = resolveBaseBranch(await git.branchLocal(), harness.project?.base_branch)
  } catch { /* sin repo/rama: base configurada o main */ }

  // Preflight de cierre: si no se puede volver a la rama base o el estado no
  // es legible, NO se inicia el merge. Antes se mergeaba y el fallo de checkout
  // posterior dejaba el ticket fuera del tablero (caso PRYE9Q2-18).
  const closurePreflight = await preflightMergeClosure(baseBranch, cwd, { ticketId: featureId })
  if (!closurePreflight.ok) {
    console.log(chalk.red('\n✗ No se puede completar el cierre del merge.'))
    for (const b of closurePreflight.blockers ?? []) {
      console.log(chalk.yellow(`    - ${b.path}: ${b.reason}`))
    }
    console.log(chalk.yellow('  Limpia/commitea esos archivos y re-corre: harness approve merge'))
    console.log(chalk.gray('  El merge NO se inició y el feature sigue en in_progress.\n'))
    process.exit(1)
  }

  // Prevención pre-merge (caso PR #7): si la branch va detrás de origin/main,
  // el squash puede chocar. Se ofrece traer main con recover automático
  // ANTES de seguir; si lo rechazas, el merge lo intenta igual y el fallo
  // trae pasos de resolución. Best-effort: sin red se sigue igual.
  try {
    await git.fetch('origin', baseBranch).catch(() => {})
    const behindRaw = await git.raw(['rev-list', '--count', `HEAD..origin/${baseBranch}`]).catch(() => '')
    const behind = parseInt(String(behindRaw).trim(), 10)
    if (Number.isFinite(behind) && behind > 0 && !resumeClosure) {
      console.log(chalk.yellow(`\n  ⚠ La branch va ${behind} commit(s) detrás de origin/${baseBranch} — el squash puede chocar.`))
      const pullFirst = await askConfirm('pullFirst', {
        message: '¿Traer main ahora con recover automático antes de mergear?',
        options,
        flag: '--pull-first <y|n>',
        promptDefault: true,
        checkpoint: {
          artifact: `progress/${featureId}/impl.json`,
          summary: `La branch va ${behind} commit(s) detrás de origin/${baseBranch}.`,
        },
      })
      if (pullFirst) {
        const { recoverMerge } = await import('../git/recover.js')
        const rec = await recoverMerge(featureId, cwd, (m) => console.log(chalk.gray(m)))
        if (!rec.ok) {
          console.log(chalk.red(`\n✗ No se pudo actualizar la branch (${rec.reason ?? 'ver arriba'}).`))
          for (const f of rec.files ?? []) console.log(chalk.yellow(`    - ${f}`))
          if (rec.detail) console.log(chalk.gray(`  ${String(rec.detail).slice(0, 400)}`))
          console.log(chalk.yellow('  Resuélvelo y re-corre: harness approve merge'))
          console.log(chalk.gray('  El feature queda en in_progress — NO se marcó Done.\n'))
          process.exit(1)
        }
        console.log(chalk.green(`  ✓ Branch actualizada — continúo al merge\n`))
      }
    }
  } catch { /* best-effort */ }
  // El resumen debe describir el mismo conjunto que se va a commitear. Antes
  // usaba `git diff HEAD`, que cuenta el worktree y omite untracked: el humano
  // aprobaba 11 archivos y el commit llevaba 51.
  const previewPlan = useGithub ? await buildCommitPlan(featureId, cwd, git) : null
  console.log(chalk.cyan('\n── Merge summary ──────────────────────────────────\n'))
  if (previewPlan && !resumeClosure) {
    const counts = summarizeCommitPlan(previewPlan)
    console.log(`  Archivos scoped a commitear: ${counts.willCommit}`)
    console.log(`  Fuera del scope (no se commitean): ${counts.outOfScope}`)
    console.log(`  Excluidos (secretos/node_modules): ${counts.excluded}`)
    console.log('  El commit se verifica después contra este conjunto.')
    console.log('  Detalle del diff: revisa tu IDE; no se imprime completo.')
  } else if (previewPlan && resumeClosure) {
    console.log('  Cierre ya mergeado: no hay commit nuevo en este run.')
  } else {
    try {
      const summary = await git.diffSummary(['HEAD'])
      console.log(`  Archivos con cambios: ${summary.files.length} (+${summary.insertions} / -${summary.deletions})`)
      console.log('  Detalle: revisa el diff en tu IDE; no se imprime completo.')
    } catch {
      console.log('  No se pudo leer el diff; revisa git status en tu IDE.')
    }
  }

  // 3. Test summary: el ledger es la fuente autoritativa; impl.tests_run es
  // una declaración del agente y no certifica por s? sola.
  const impl = previewPlan?.impl ?? await readOutput('implementer', featureId, cwd) ?? await readOutput('programador', featureId, cwd)
  const latestLedger = await latestExecutions(featureId, cwd).catch(() => new Map())
  const machineEntries = [...latestLedger.values()].filter(entry => entry.kind === 'acceptance')
  const machineSummary = summarizeExecutionStatuses(machineEntries)
  console.log(`  Resultado máquina (ledger): ${formatStatusSummary(machineSummary)}`)
  if (machineSummary.total === 0) {
    console.log('  (sin ejecuciones de aceptación en execution.jsonl)')
  }
  if (impl?.tests_run) {
    const declaredSummary = summarizeDeclaredTests(impl.tests_run)
    console.log(`  Tests declarados (impl.json, no certifica): ${formatStatusSummary(declaredSummary)}`)
    console.log(`  Artefacto: progress/${featureId}/impl.json`)
  }
  if (Array.isArray(impl?.gates) && impl.gates.length > 0) {
    const gatesSummary = summarizeExecutionStatuses(impl.gates)
    console.log(`  Gates declarados (impl.json): ${formatStatusSummary(gatesSummary)}`)
    for (const line of formatGateRuns(impl.gates).slice(0, 10)) {
      console.log(`    ${line}`)
    }
  }

  // 4. Reviewer output (compacta: el detalle vive en review.json)
  const review = await readOutput('reviewer', featureId, cwd)
  if (review) {
    const blocking = blockingFindings(review).length
    const risks = riskFindings(review).length
    const limits = limitations(review).length
    console.log(`  Reviewer: ${review.approved ? 'aprobado' : 'rechazado'} · ${blocking} blocking · ${risks} risk` +
      (limits ? ` · ${limits} limitación(es) de revisión` : ''))
    console.log(`  Artefacto: progress/${featureId}/review.json`)
  }

  // 5. Move to QA status in Jira. En un rerun de cierre ya se hizo antes.
  if (!resumeClosure) {
    await jiraTransition(featureId, 'qa_status', 'Agent tests complete — awaiting manual QA', cwd)
  }

  // 6. Confirm manual tests done
  const qaMatrixForManual = await readOutput('qa', featureId, cwd).catch(() => null)
  const mergeSummary = qaMatrixForManual
    ? matrixSummary(qaMatrixForManual)
    : 'Matriz QA no disponible'
  console.log(chalk.cyan('\n── Manual Test Cases ──────────────────────────────\n'))
  if (qaMatrixForManual) {
    const counts = matrixCounts(qaMatrixForManual)
    console.log(`  Manuales: ${counts.manual} · Automáticos: ${counts.automated}`)
  }
  console.log(`  Artefacto: progress/${featureId}/qa_matrix.md`)
  console.log('  Ejecuta los manuales en Jira y márcalos Pass antes de continuar.\n')

  const requireManualConfirmation = needsManualDoneConfirmation(qaMatrixForManual)
  let manualDone = resumeClosure || priorMergeState?.manual_done === true
  if (!requireManualConfirmation) {
    console.log(chalk.gray('  Sin tests manuales en la matriz: no requiere confirmación --manual-done.'))
    if (!priorMergeState?.manual_done) {
      await writeMergeState(featureId, {
        manual_done: true,
        manual_done_mode: 'auto_no_manual',
        manual_done_at: new Date().toISOString(),
      }, cwd).catch(() => {})
    }
    manualDone = true
  }
  if (!manualDone) {
    manualDone = await askConfirm('manualDone', {
      message: 'Have you completed and passed all manual test cases in Jira?',
      options,
      flag: '--manual-done',
      promptDefault: false,
      checkpoint: {
        artifact: `progress/${featureId}/qa_matrix.md`,
        summary: mergeSummary,
      },
    })
    if (manualDone) {
      await writeMergeState(featureId, {
        manual_done: true,
        manual_done_at: new Date().toISOString(),
      }, cwd).catch(() => {})
    }
  }

  if (!manualDone) {
    console.log(chalk.yellow('\nComplete manual test cases first, then re-run: harness approve merge'))
    console.log(chalk.yellow('Si alguno FALLÓ, regístralo con: harness fail (crea Bug y encarga el fix)\n'))
    process.exit(0)
  }

  // 6-bis. Promoción al core: si hay candidatos confirmed/action=new con
  // .core.md, la decisión humana se pregunta y se registra (no automática).
  {
    const stateForCore = await readTicketState(featureId, cwd).catch(() => null) ?? {}
    const coreReview = stateForCore.core_review ?? {}
    corePromotionCandidates = (Array.isArray(coreReview.candidates) ? coreReview.candidates : [])
      .filter(c => c?.status === 'confirmed' && c?.action === 'new' && String(c?.artifact ?? '').trim())
    promotionDecision = coreReview.promotion_decision ?? null
    if (corePromotionCandidates.length > 0 && !promotionDecision) {
      const accepted = await askConfirm('promoteCore', {
        message: `¿Promover al core ${corePromotionCandidates.length} candidato(s) confirmado(s)?`,
        options,
        flag: '--promote-core <y|n>',
        promptDefault: false,
        checkpoint: {
          artifact: `progress/${featureId}/state.json`,
          summary: corePromotionCandidates.map(c => c.id || c.capability).join(', '),
        },
      })
      promotionDecision = {
        accepted: accepted === true,
        decided_by: process.env.USER ?? process.env.USERNAME ?? 'human',
        decided_at: new Date().toISOString(),
        candidates: corePromotionCandidates.map(c => c.id || c.capability),
        promoted: false,
      }
      await updateTicketState(featureId, {
        core_review: { ...coreReview, promotion_decision: promotionDecision },
      }, cwd).catch(() => {})
    }
  }

  // 7. Final confirmation. En modo no interactivo el merge exige una flag
  // explícita: --yes nunca confirma un merge por sí solo.
  let confirmed = resumeClosure || priorMergeState?.confirm_merge === true
  if (!confirmed) {
    confirmed = await askConfirm('confirmMerge', {
      message: `Execute git merge for ${featureId}?`,
      options,
      flag: '--confirm-merge',
      promptDefault: false,
      checkpoint: {
        artifact: `progress/${featureId}/impl.json`,
        summary: mergeSummary,
      },
    })
    if (confirmed) {
      await writeMergeState(featureId, {
        confirm_merge: true,
        confirm_merge_at: new Date().toISOString(),
      }, cwd).catch(() => {})
    }
  }

  if (!confirmed) {
    console.log(chalk.yellow('\nMerge cancelled.\n'))
    process.exit(0)
  }

  // 8. GitHub PR + squash merge
  const ticket = await getTicket(featureId).catch(() => null)
  const reviewerOutput = await readOutput('reviewer', featureId, cwd)

  // Un fallo del cierre posterior al merge (tag, push, bookkeeping) no debe
  // terminar marcando el ticket Done: el merge está a salvo, pero el cierre
  // sigue pendiente. El catch de abajo lo registra aquí.
  let closureFailure = null

  if (useGithub) {
    // ── Commit-total por ticket: el squash lleva los archivos declarados
    // por el programador en progress/<T>/impl.json (files_modified) + TODA
    // la carpeta progress/<T>/ (specs, discovery, qa_matrix, playwright,
    // impl, review, arch_diff, context, fails, roast...). Todo lo trabajado
    // en cada fase se commitea. Lo demás (otros tickets, scaffolding, ruido)
    // queda fuera y se reporta. Se filtran node_modules, .env secretos.
    // Ver `mergeScope.js` (puro, testeado) para la lógica de partición.
    // Auto-sync: completa files_modified con la carpeta del ticket antes de
    // calcular el scope, para que impl.json en disco quede como fuente completa.
    // En un cierre ya mergeado no hay commit que hacer: sincronizar aquí solo
    // ensucia impl.json y bloquea el checkout a la base (A-30).
    if (!initialClosure.merged) {
      try {
        const syncRes = await syncImplFilesModified(featureId, cwd)
        if (syncRes?.added?.length) console.log(chalk.gray(`  ○ impl.json auto-completado con ${syncRes.added.length} archivo(s) del ticket`))
      } catch { /* best-effort */ }
    }
    const plan = await buildCommitPlan(featureId, cwd, git)
    const { declaredFiles, boundary, ignored, scopedSet, st: stMerge,
      scoped: scopedDirty, excluded, unscoped: unscopedDirty, orphanDocs } = plan
    if ((orphanDocs ?? []).length > 0) {
      console.log(chalk.red(`\n✗ Doc(s) mencionados en tasks.md están modificados fuera del scope de ${featureId}:`))
      for (const p of orphanDocs) console.log(chalk.red(`    - ${p}`))
      console.log(chalk.yellow(
        '  Declaralos en `doc_impact` (status updated/handoff -> doc_review) o revertí el cambio antes de mergear.\n'
      ))
      process.exit(1)
    }
    if ((scopedSet.rejected ?? []).length > 0) {
      console.log(chalk.yellow(`\n  ⚠ ${scopedSet.rejected.length} archivo(s) declarados fuera del scope commiteable (no se commitean):`))
      for (const item of scopedSet.rejected.slice(0, 20)) {
        console.log(chalk.yellow(`    - ${item.path}: ${item.reason}`))
      }
      console.log(chalk.gray('    Corrige files_modified o declara el root con harness setup.\n'))
    }

    // Detectar archivos sucios fuera del scope: warning, no bloqueo. El
    // humano decide si los commitea manualmente o los descarta. El squash
    // solo lleva lo scoped al ticket (files_modified + specs + playwright);
    // el resto queda en el working tree para que puedas cambiar de ticket
    // sin que el merge te bloquee.

    if (unscopedDirty.length > 0) {
      console.log(chalk.yellow(`\n  ⚠ Archivos fuera del scope de ${featureId} (no se commitean):`))
      for (const p of unscopedDirty.slice(0, 20)) console.log(chalk.gray(`    - ${p}`))
      if (unscopedDirty.length > 20) console.log(chalk.gray(`    ... (+${unscopedDirty.length - 20} más)`))
      console.log(chalk.gray(`    Si pertenecen a otro ticket, commitealos manualmente. Si son ruido, descártalos.\n`))
    }

    // Conformidad con el Mapa de código (cláusula de abuelo: solo archivos
    // NUEVOS). Cada nuevo en files_modified debe vivir bajo un dir del mapa
    // o estar declarado en tasks.md. Lo demás se lista y el humano decide.
    {
      const { extractCodeMap, checkPathConformity } = await import('../architecture/map.js')
      const norm = (p) => p.replace(/\\/g, '/').replace(/^\.\//, '')
      const newFiles = new Set([...(stMerge.created ?? []), ...(stMerge.not_added ?? [])].map(norm))
      const declaredNew = declaredFiles.filter(f => newFiles.has(norm(f)))
      if (declaredNew.length > 0) {
        const archText = await readFile(join(cwd, 'docs', 'architecture.md'), 'utf8').catch(() => '')
        const { found, dirs } = extractCodeMap(archText)
        const tasksText = await readFile(join(cwd, 'progress', featureId, 'specs', 'tasks.md'), 'utf8').catch(() => '')
        if (!found) {
          console.log(chalk.yellow(`  ⚠ Sin Mapa de código en docs/architecture.md — conformidad no verificable (Gate 1 lo exige desde esta versión).`))
        } else {
          const violations = checkPathConformity({ files: declaredNew, mapDirs: dirs, tasksText })
          if (violations.length > 0) {
            console.log(chalk.yellow(`\n  ⚠ ${violations.length} archivo(s) nuevo(s) fuera del Mapa de código y no declarados en tasks.md:`))
            for (const v of violations) console.log(chalk.yellow(`    - ${v.file} (${v.reason})`))
            const proceedOffMap = await askConfirm('acceptOffMap', {
              message: '¿Mergear igual con archivos fuera del mapa?',
              options,
              flag: '--accept-off-map',
              promptDefault: false,
              checkpoint: {
                artifact: `progress/${featureId}/impl.json`,
                summary: `${violations.length} archivo(s) nuevo(s) fuera del Mapa de código.`,
              },
            })
            if (!proceedOffMap) {
              console.log(chalk.yellow('\nUbica los archivos según el mapa (o declara en tasks.md / amplía el mapa con el arquitecto) y re-corre: harness approve merge'))
              console.log(chalk.gray('  El feature queda en in_progress — NO se marcó Done.\n'))
              process.exit(0)
            }
          }
        }
      }
    }

    // staged = scopedDirty (los que pasaron el filtro de excluidos Y están
    // en el scope). excluded nunca se commitea. unscopedDirty ya se reportó.
    const staged = scopedDirty

    if (!initialClosure.merged && staged.length > 0) {
      const commitSpin = ora(`Commit de ${staged.length} archivo(s) scoped a ${featureId}...`).start()
      try {
        // No fosilizar marcadores: si algún archivo staged trae <<<<<<< de un
        // merge/stash previo, commitearlo envenenaría el PR. Fallar claro.
        const { filesWithConflictMarkers } = await import('../git/branches.js')
        const marked = await filesWithConflictMarkers(cwd, staged).catch(() => [])
        if (marked.length > 0) {
          commitSpin.fail(`Commit abortado: marcadores de conflicto en ${marked.join(', ')}`)
          console.log(chalk.yellow('  Resuélvelos a mano (o: harness doctor --fix) y re-corre: harness approve merge'))
          console.log(chalk.gray('  El feature queda en in_progress — NO se marcó Done.\n'))
          process.exit(1)
        }
        await git.add(staged)
        await git.commit(`feat(${featureId}): ${ticket?.fields?.summary ?? featureId}`)
        const committedRaw = await git.raw(['show', '--pretty=format:', '--name-only', 'HEAD'])
          .catch(() => '')
        const verification = verifyCommitPaths({
          expected: staged,
          committed: String(committedRaw).split(/\r?\n/),
        })
        if (!verification.ok) {
          commitSpin.fail(`Commit incompleto: faltan ${verification.missing.length} archivo(s) del scope`)
          for (const path of verification.missing.slice(0, 20)) {
            console.log(chalk.red(`    - ${path}`))
          }
          console.log(chalk.yellow('  El commit quedó en la branch, pero el PR no debe crearse incompleto.'))
          console.log(chalk.gray('  Corrige el scope/commit y re-corre: harness approve merge\n'))
          process.exit(1)
        }
        commitSpin.succeed(`Trabajo commiteado (${staged.length} archivo(s) scoped, verificados)`)
      } catch (err) {
        if (/nothing to commit/i.test(err.message)) {
          commitSpin.succeed('Nada que commitear')
        } else {
          commitSpin.fail(`Commit falló: ${err.message}`)
          console.log(chalk.yellow('  Haz commit manual y re-corre: harness approve merge'))
          console.log(chalk.gray('  El feature queda en in_progress — NO se marcó Done.\n'))
          process.exit(1)
        }
      }
    } else if (declaredFiles.length === 0) {
      console.log(chalk.gray('  ○ Sin files_modified en impl_<T>.json — no se commitea nada'))
    }

    // Si la reconciliación remota ya encontró el merge, no se hace push ni se
    // crea otro PR: se salta directo al cierre (tag/Done/bookkeeping).
    let pr = remoteClosure.merged && remoteClosure.pr
      ? { number: remoteClosure.pr }
      : (initialClosure.merged && priorMergeState?.pr ? { number: priorMergeState.pr } : null)
    let alreadyMerged = initialClosure.merged === true || remoteClosure.merged === true
    // Distingue un fallo del merge de un fallo del cierre posterior. El código
    // ya está a salvo en el primer caso, pero el ticket no está cerrado.
    let mergedThisRun = alreadyMerged
    if (alreadyMerged) {
      const mergedPr = pr?.number ?? priorMergeState?.pr
      console.log(chalk.gray(
        mergedPr
          ? `  ○ PR #${mergedPr} ya mergeado — sin push ni PR nuevo`
          : '  ○ Cierre ya mergeado (sin PR registrado) — sin push ni PR nuevo'
      ))
    } else {
      const pushSpinner = ora(`Push de ${featureId} a origin...`).start()
      try {
        await git.push('origin', featureId)
        pushSpinner.succeed(`Branch ${featureId} en origin`)
      } catch (err) {
        // Rerun con bookkeeping incompleto: la branch local ya no existe pero el
        // PR está mergeado — continuar al bookkeeping en vez de atascarse
        const merged = await findMergedPR(featureId)
        if (merged) {
          pr = merged
          alreadyMerged = true
          mergedThisRun = true
          await writeMergeState(featureId, {
            merged: true, pr: pr.number, base_branch: baseBranch, closure_pending: true,
          }, cwd).catch(() => {})
          pushSpinner.warn(`Branch local ausente pero PR #${pr.number} ya mergeado — completando bookkeeping`)
        } else {
          pushSpinner.fail(`Push falló: ${err.message}`)
          console.log(chalk.yellow('  Haz push manual: git push -u origin ' + featureId))
          console.log(chalk.yellow('  y re-corre: harness approve merge'))
          console.log(chalk.gray('  El feature queda en in_progress — NO se marcó Done.\n'))
          process.exit(1)
        }
      }
    }

    try {
      if (!alreadyMerged) {
        // Sin commits no hay PR posible — fallar claro en vez del 422 críptico
        // ("No commits between main and <branch>"). Contar con two-dot
        // (main..head): simple-git log({from, to}) usa three-dot y da falsos
        // negativos cuando main avanzó y la branch está estancada.
        let aheadCount = -1
        try {
          const raw = await git.raw(['rev-list', '--count', `${baseBranch}..${featureId}`])
          aheadCount = parseInt(String(raw).trim(), 10)
        } catch { aheadCount = -1 }
        if (aheadCount === 0) {
          console.log(chalk.red(`\n✗ La branch ${featureId} no tiene commits sobre ${baseBranch}.`))
          console.log(chalk.yellow(`  Haz commit del trabajo primero y re-corre: harness approve merge`))
          console.log(chalk.gray(`  Ej: git add -A; git commit -m "feat(${featureId}): ..."; git push origin ${featureId}`))
          console.log(chalk.gray('  El feature queda en in_progress — NO se marcó Done.\n'))
          process.exit(1)
        }

        const prSpinner = ora('Creando Pull Request...').start()
        try {
          pr = await createPR({
            title: `${featureId}: ${ticket?.fields?.summary ?? featureId}`,
            head:  featureId,
            base:  baseBranch,
            body:  buildPRBody(featureId, ticket, reviewerOutput),
          })
          prSpinner.succeed(`PR #${pr.number} creado`)
        } catch (err) {
          // Rerun tras fallo parcial o merge manual: recuperar el PR existente
          const open = await findPRByHead(featureId, 'open').catch(() => null)
          if (open) {
            pr = open
            prSpinner.warn(`PR #${pr.number} ya existe — continuando con ese PR`)
          } else {
            const merged = await findMergedPR(featureId)
            if (merged) {
              pr = merged
              alreadyMerged = true
              mergedThisRun = true
              await writeMergeState(featureId, {
                merged: true, pr: pr.number, base_branch: baseBranch, closure_pending: true,
              }, cwd).catch(() => {})
              prSpinner.warn(`PR #${pr.number} ya fue mergeado — completando bookkeeping`)
            } else {
              prSpinner.fail(`GitHub PR falló: ${err.message}`)
              console.log(chalk.yellow('  Resuelve el problema y re-corre: harness approve merge'))
              console.log(chalk.gray('  El feature queda en in_progress — NO se marcó Done.\n'))
              process.exit(1)
            }
          }
        }

        if (!alreadyMerged) {
          // Protección ante commits manuales: el squash mete TODA la branch,
          // incluidos commits hechos a mano fuera del scope (ej. un arch(...)
          // sobre docs/architecture.md o feature_list.json tocado a mano).
          // Se lista lo fuera de scope y el humano decide antes de mergear.
          const normPr = (p) => p.replace(/\\/g, '/').replace(/^\.\//, '')
          let prExtraFiles = []
          try {
            await git.fetch('origin', baseBranch).catch(() => {})
            const baseRef = await git.raw(['rev-parse', `origin/${baseBranch}`]).catch(() => baseBranch)
            const raw = await git.raw(['diff', '--name-only', `${baseRef.trim()}...${featureId}`]).catch(() => '')
            prExtraFiles = raw.split('\n').map(s => s.trim()).filter(Boolean).map(normPr)
              .filter(p => !scopedSet.has(p))
          } catch { /* best-effort: sin esta lista igual se intenta el merge */ }
          if (prExtraFiles.length > 0) {
            console.log(chalk.yellow(`\n  ⚠ El PR incluye ${prExtraFiles.length} archivo(s) fuera del scope de ${featureId}:`))
            for (const p of prExtraFiles.slice(0, 20)) console.log(chalk.yellow(`    - ${p}`))
            if (prExtraFiles.length > 20) console.log(chalk.gray(`    ... (+${prExtraFiles.length - 20} más)`))
            console.log(chalk.cyan(
              '\n  Qué hacer (aplica a cualquier archivo, no solo config):\n' +
              '    1) Si pertenece al ticket: declaralo en su contrato/impl (files_modified o doc_impact) y re-revisá.\n' +
              '    2) Si es de proyecto/base: sacalo de la rama del ticket e integralo en la base con ' +
              '`harness base commit <archivos...>` antes de crear/reanudar la rama.\n' +
              '    3) Si es de otro ticket: no debe ir en este PR.'
            ))
            const proceedAnyway = await askConfirm('proceedAnyway', {
              message: `¿Mergear con esos archivos incluidos en el squash?`,
              options,
              flag: '--proceed-anyway',
              promptDefault: false,
              checkpoint: {
                artifact: `progress/${featureId}/impl.json`,
                summary: `${prExtraFiles.length} archivo(s) fuera del scope del ticket.`,
              },
            })
            if (!proceedAnyway) {
              console.log(chalk.yellow('\nMerge cancelado. Limpia la branch (mueve esos archivos a su ticket) y re-corre: harness approve merge'))
              console.log(chalk.gray('  El feature queda en in_progress — NO se marcó Done.\n'))
              process.exit(0)
            }
          }
          const mergeSpinner = ora('Squash merge...').start()
          try {
            await mergePR(pr.number, 'squash')
            mergedThisRun = true
            await writeMergeState(featureId, {
              merged: true, pr: pr.number, base_branch: baseBranch, closure_pending: true,
            }, cwd).catch(() => {})
            mergeSpinner.succeed('Squash merge completado')
          } catch (err) {
            mergeSpinner.fail(`Squash merge falló: ${err.message}`)
            if (/conflict/i.test(err.message)) {
              console.log(chalk.yellow(`\n  El PR #${pr.number} choca con ${baseBranch} (${baseBranch} avanzó o hay commits manuales en conflicto).`))
              console.log(chalk.gray(`  Para resolver:`))
              console.log(chalk.gray(`    1. git checkout ${featureId}`))
              console.log(chalk.gray(`    2. git fetch origin && git merge origin/${baseBranch}`))
              console.log(chalk.gray(`    3. resuelve los conflictos (architecture.md: conserva AMBAS secciones; feature_list.json: conserva ambas entradas; history.md: une ambos)`))
              console.log(chalk.gray(`    4. git add <resueltos> && git commit && git push origin ${featureId}`))
              console.log(chalk.gray(`    5. re-corre: harness approve merge (retoma el PR abierto y mergea)`))
            } else {
              console.log(chalk.yellow(`  Mergea el PR #${pr.number} manualmente en GitHub y re-corre: harness approve merge`))
            }
            console.log(chalk.gray('  El feature queda en in_progress — NO se marcó Done.\n'))
            process.exit(1)
          }
        }
      }

      // Limpiar branch local (no remota) — usa el `git` externo del inicio
      // de approveMerge (redeclararlo aquí rompe el pre-check con TDZ).
      // El propio run ensucia bookkeeping (history.md vía appendHistory en
      // fallbacks/transiciones) DESPUÉS del scoped-commit: sin stash, este
      // checkout aborta con "would be overwritten" aunque el squash ya quedó
      // mergeado (caso real PRYE9Q2-54). Stash + pop tras el pull.
      const { stashDirtyTree: stashPreMain } = await import('../git/branches.js')
      // Checkpoint de cierre: el run ensució state/merge_state/impl en la
      // branch del ticket. Se commitea SOLO progress/<T>/ para dejar el árbol
      // limpio antes del checkout, sin stashear archivos fuera de frontera
      // (A-30). El estado final se escribe en la base después del cambio.
      const ticketDirty = await git.raw(['status', '--porcelain', '--', `progress/${featureId}`]).catch(() => '')
      if (String(ticketDirty).trim()) {
        try {
          await git.add(`progress/${featureId}`)
          await git.commit(`chore(${featureId}): checkpoint de cierre`)
          console.log(chalk.gray('  [git] checkpoint de cierre commiteado'))
        } catch (err) {
          console.log(chalk.yellow(`  ⚠ No se pudo commitear el checkpoint de cierre: ${err.message}`))
        }
      }
      // El checkpoint de cierre es la verdad del ticket. Se snapshot-ea antes
      // de cambiar a la base: state.json y timeline.jsonl no viajan en el
      // squash y el checkout los elimina. Sin esto, writeMergeState los
      // recreaba con defaults y perdía gates/historial (D-2).
      let ticketSnapshot = null
      try {
        const { snapshotTicketArtifacts } = await import('../state/ticketSnapshot.js')
        ticketSnapshot = await snapshotTicketArtifacts(featureId, cwd)
        if (ticketSnapshot) {
          console.log(chalk.gray('  [git] snapshot de artefactos del ticket antes del checkout'))
        }
      } catch (err) {
        console.log(chalk.red(`\n  ✗ No se pudo snapshotear progress/${featureId}: ${err.message}`))
        console.log(chalk.yellow('    El cierre se detiene para no reemplazar el estado por defaults.\n'))
        process.exit(1)
      }
      const preMainStash = await stashPreMain(featureId, cwd).catch(() => ({ stashed: false }))
      if (preMainStash.stashed) {
        console.log(chalk.gray('  [git] stash automático pre-checkout main (se restaura tras el pull)'))
      }
      await git.checkout(baseBranch)
      // Pull con manejo de conflictos: si origin/main tiene cambios que el
      // working tree local pisa (típico: package.json con bump pendiente),
      // un pull puede:
      //  1) Fast-forward limpio → ok
      //  2) Merge con conflict → repo queda en "needs merge" (no se puede stash)
      //  3) Local changes que el pull abortaría → repo queda con cambios staged
      //
      // Estrategia: si el pull falla, primero abortar el merge (si está en
      // estado conflicted), luego stash + pull + pop. Si stash+pop también
      // falla, dejar mensaje accionable (no abortar el flujo — el feature
      // ya está mergeado, el bookkeeping puede esperar).
      try {
        await git.pull('origin', baseBranch)
      } catch (pullErr) {
        // Si el pull dejó el repo en estado de merge conflictivo, abortar
        try { await git.raw(['merge', '--abort']) } catch { /* no estaba en merge */ }
        const stashMsg = `harness-auto-stash: pre-pull of main during ${featureId} merge`
        try {
          await git.raw(['stash', 'push', '-u', '-m', stashMsg])
          await git.pull('origin', baseBranch)
          const { popStashWithAutoResolve } = await import('../git/branches.js')
          const popRes = await popStashWithAutoResolve(cwd, { ticketId: featureId, match: stashMsg })
          if (!popRes.ok) {
            // El pop quedó incompleto tras el pull. El feature está mergeado,
            // pero el árbol local necesita resolución manual.
            console.log(chalk.yellow(`  ⚠ Pull OK pero stash pop quedó incompleto:`))
            console.log(chalk.gray(`    ${popRes.error}`))
            if ((popRes.autoResolved ?? []).length > 0) {
              console.log(chalk.gray(`    Auto-fusionado: ${popRes.autoResolved.join(', ')}`))
            }
            console.log(chalk.gray(`    El feature está mergeado. Para resolver:`))
            console.log(chalk.gray(`    1. git status           # ver archivos con conflicto`))
            console.log(chalk.gray(`    2. resolver los <<<<</=====/>>>>>`))
            console.log(chalk.gray(`    3. git add <resueltos> && git commit`))
            console.log(chalk.gray(`    4. git stash list       # si quedó el stash, verifica y dropea`))
          }
        } catch (innerErr) {
          console.log(chalk.yellow(`  ⚠ Pull con conflictos tras merge: ${innerErr.message}`))
          console.log(chalk.gray('    El CLI intentó merge --abort + stash + pull + pop, falló. Resolver manualmente:'))
          console.log(chalk.gray('    git status      # ver conflictos'))
          console.log(chalk.gray('    resolver <<<<</=====/>>>>>'))
          console.log(chalk.gray('    git add <resolved>; git commit'))
          console.log(chalk.gray(`    git stash list  # ver: ${stashMsg}`))
        }
      }
      await git.branch(['-d', featureId]).catch(() => {})

      // Restaurar el stash pre-checkout (bookkeeping ensuciado por el propio
      // run): el bookkeeping-commit de abajo lo recoge en main. Punto único
      // con verificación por estado real + auto-fusión (ver branches.js: el
      // pop puede salir 0 dejando UU en feature_list.json — caso PRYE9Q2-258).
      preMainPopOk = !preMainStash.stashed
      if (preMainStash.stashed) {
        const { popStashWithAutoResolve } = await import('../git/branches.js')
        const popRes = await popStashWithAutoResolve(cwd, { ticketId: featureId, match: preMainStash.message ?? 'harness-auto-stash' })
        if (popRes.ok) {
          console.log(chalk.gray('  [git] stash pre-checkout restaurado' +
            ((popRes.autoResolved ?? []).length > 0 ? ` (estado auto-fusionado: ${popRes.autoResolved.join(', ')})` : '')))
          preMainPopOk = true
        } else {
          console.log(chalk.yellow(`  ⚠ No se pudo restaurar el stash pre-checkout:`))
          console.log(chalk.gray(`    ${popRes.error}`))
          if ((popRes.autoResolved ?? []).length > 0) {
            console.log(chalk.gray(`    Auto-fusionado: ${popRes.autoResolved.join(', ')}`))
          }
          const pending = popRes.needsManual ?? []
          if (pending.length > 0) {
            console.log(chalk.yellow(`  ⚠ Archivos con marcadores de conflicto (resuélvelos antes de seguir):`))
            for (const p of pending) console.log(chalk.yellow(`    - ${p}`))
          }
          console.log(chalk.gray(`    git stash list  # ver: ${preMainStash.message}`))
          console.log(chalk.gray(`    Resuélvelo a mano antes de seguir (el feature YA está mergeado).`))
        }
      }

      // Restaurar los artefactos del ticket sobre la base antes de escribir
      // merge_state. El snapshot manda: es el checkpoint de cierre, no un
      // default derivado de feature_list.
      if (ticketSnapshot) {
        const { restoreTicketArtifacts, cleanupTicketSnapshot } = await import('../state/ticketSnapshot.js')
        try {
          await restoreTicketArtifacts(ticketSnapshot, cwd)
          console.log(chalk.gray('  [git] estado y timeline del ticket restaurados en la base'))
        } catch (err) {
          console.log(chalk.red(`\n  ✗ No se pudo restaurar progress/${featureId} en la base: ${err.message}`))
          console.log(chalk.yellow(`    Snapshot conservado en: ${ticketSnapshot.dir}`))
          console.log(chalk.yellow('    El cierre se detiene para no reemplazar el estado por defaults.\n'))
          process.exit(1)
        }
        await cleanupTicketSnapshot(ticketSnapshot)
        ticketSnapshot = null
      }

      // A-44: el estado `merged:true` debe existir en la base ANTES del bump.
      // Antes se escribía en la branch del ticket y el checkpoint quedaba en
      // un commit que el squash no incluía; al volver a main el pre-commit de
      // `doctor` veía un ticket in_progress sin merge y bloqueaba el bump.
      await writeMergeState(featureId, {
        merged: true,
        pr: pr?.number ?? priorMergeState?.pr ?? null,
        base_branch: baseBranch,
        closure_pending: true,
      }, cwd)

      // La decisión de release nace en discovery, puede corregirse en review y
      // se expresa como `version_decisions.repo-release` o `release.bump`.
      // El CLI solo valida y ejecuta; no elige la operación.
      const versioning = harnessConfig.project?.versioning
      const discoveryOutput = await readOutput('discovery', featureId, cwd).catch(() => null)
      const reviewerReleaseOutput = await readOutput('reviewer', featureId, cwd).catch(() => null)
      const versionResolution = normalizeVersionDecisions({
        ...(discoveryOutput ?? {}),
        release: reviewerReleaseOutput?.release ?? discoveryOutput?.release,
        version_decisions: discoveryOutput?.version_decisions ?? [],
      }, versioning?.targets ?? {})
      if (versionResolution.issues.length > 0) {
        console.log(chalk.red('\n  ✗ Decisiones de versión inválidas:'))
        for (const issue of versionResolution.issues) console.log(chalk.yellow(`    - ${issue}`))
        console.log(chalk.yellow(
          '\n  Corrige discovery.version_decisions[] o project.versioning.targets y re-corre.\n'
        ))
        process.exit(1)
      }
      const repoRelease = versionResolution.repoRelease
      const releaseOperation = repoRelease?.operation ?? 'no_change'
      const releaseBump = releaseOperation === 'increment'
        ? repoRelease.part
        : (releaseOperation === 'no_change' ? 'none' : null)
      const releaseValue = repoRelease?.value ?? null
      const releaseSource = repoRelease?.source ?? 'none'
      const releaseReason = repoRelease?.reason ?? ''
      const releaseRecord = {
        operation: releaseOperation,
        bump: releaseBump,
        value: releaseValue,
        source: releaseSource,
        reason: releaseReason,
      }

      // Un cambio de archivo de versión sin decisión es un cambio no autorizado.
      const implForVersions = await readOutput('programador', featureId, cwd).catch(() => null)
        ?? await readOutput('implementer', featureId, cwd).catch(() => null)
      // Solo cuenta como cambio de versión si el diff toca una línea semver del
      // archivo fuente. Cambiar package.json por dependencias no bloquea.
      const versionSources = [...new Set([
        versioning?.file ?? 'package.json',
        ...Object.values(versioning?.targets ?? {}).map(cfg => cfg?.source).filter(Boolean),
      ].map(String))]
      const changedVersionFiles = []
      for (const source of versionSources) {
        const diff = await git.raw(['diff', `${baseBranch}...HEAD`, '--', source]).catch(() => '')
        if (!diff) continue
        // package.json puede cambiar por dependencias; solo importa la línea
        // `"version": "x.y.z"`. Un archivo de versión dedicado usa semver.
        const re = source === 'package.json' && versioning?.provider !== 'file'
          ? /^[+-](?![+-]).*"version"\s*:\s*"\d+\.\d+\.\d+/m
          : /^[+-](?![+-]).*\d+\.\d+\.\d+/m
        if (re.test(diff)) changedVersionFiles.push(source)
      }
      const unauthorizedVersionChanges = versionChangeIssues({
        impl: implForVersions,
        discovery: discoveryOutput,
        targets: versioning?.targets ?? {},
        versioning,
        files: changedVersionFiles,
      })
      if (unauthorizedVersionChanges.length > 0) {
        console.log(chalk.red('\n  ✗ Cambio de versión no autorizado:'))
        for (const issue of unauthorizedVersionChanges) console.log(chalk.yellow(`    - ${issue}`))
        console.log(chalk.yellow(
          '\n  Declara la decisión de versión correspondiente en discovery.version_decisions[] ' +
          'o revierte el archivo de versión.\n'
        ))
        process.exit(1)
      }

      const closureAtTag = closurePlan(await readMergeState(featureId, cwd).catch(() => null))
      if (releaseOperation === 'no_change' || releaseBump === 'none') {
        const priorTag = priorMergeState?.tag ?? null
        if (priorTag) {
          pendingTag = priorTag
          pendingTagSha = await verifyExistingTag({ git, tag: priorTag })
        }
        await writeMergeState(featureId, {
          release_skipped: true,
          tag: priorTag,
          release: releaseRecord,
          closure_pending: true,
        }, cwd)
        console.log(chalk.gray(
          `  ○ Sin release (${releaseSource}${releaseReason ? `: ${releaseReason}` : ''})` +
          (priorTag ? ` — se conserva el tag ${priorTag}` : ' — cierre sin tag')
        ))
      } else if (closureAtTag.tagged && priorMergeState?.tag) {
        // Rerun con tag ya registrado: no basta con confiar en el flag. Se
        // verifica que el ref exista y apunte al commit del bump (A-19); si el
        // tag histórico apunta a origin/<base>, el cierre no puede declararse.
        const priorTag = priorMergeState?.tag
        if (priorTag) {
          pendingTag = priorTag
          pendingTagSha = await verifyExistingTag({ git, tag: priorTag })
          await writeMergeState(featureId, {
            release: releaseRecord,
            closure_pending: true,
          }, cwd).catch(() => {})
        }
        console.log(chalk.gray(`  ○ Tag ${priorTag ?? ''} ya registrado — verificado`))
      } else {
        const currentVersion = await readVersion({ cwd, versioning })
        if (!currentVersion.available) {
          console.log(chalk.gray(
            `  ○ Sin fuente de versión (${currentVersion.reason ?? 'no disponible'}) — omitiendo tag`
          ))
        } else {
          const tags = (await git.tags().catch(() => ({ all: [] }))).all ?? []
          let plan
          if (releaseOperation === 'increment') {
            plan = planBump(currentVersion.version, tags, {
              bump: releaseBump,
              forceBump: true,
            })
          } else if (releaseOperation === 'set' || releaseOperation === 'pin') {
            plan = currentVersion.version === releaseValue
              ? { action: 'tag-current', version: currentVersion.version }
              : { action: 'set', from: currentVersion.version, version: releaseValue }
          } else if (releaseOperation === 'tag_current') {
            plan = { action: 'tag-current', version: currentVersion.version }
          } else {
            plan = { action: 'invalid', version: currentVersion.version }
          }
          if (plan.action === 'invalid') {
            console.log(chalk.yellow(`  ⚠ Versión inválida (${currentVersion.version}) — omitiendo tag`))
          } else {
            const tag = `v${plan.version}`
            const localTagSha = (await git.raw(['rev-parse', '--verify', `refs/tags/${tag}^{}`]).catch(() => '')).trim()
            if (localTagSha || await tagExists(tag)) {
              pendingTag = tag
              pendingTagSha = await verifyExistingTag({ git, tag })
              await writeMergeState(featureId, {
                tag,
                release: releaseRecord,
                closure_pending: true,
              }, cwd).catch(() => {})
              console.log(chalk.gray(`  ○ Tag ${tag} ya existe — omitiendo creación`))
            } else {
              const bumpSpin = ora(`Commit de bump ${tag}...`).start()
              let canTag = true
              try {
                if (plan.action === 'bump' || plan.action === 'normalize-up') {
                  // El adaptador solo escribe la fuente declarada (package.json
                  // o un archivo de versión). No ejecuta comandos del proyecto.
                  // En normalize-up la base es el último tag: la versión del
                  // árbol retrocedió y el próximo release debe quedar por encima.
                  const base = plan.action === 'normalize-up'
                    ? { ...currentVersion, version: plan.latest }
                    : currentVersion
                  const bumped = await bumpVersion({ cwd, versioning, current: base, bump: releaseBump })
                  if (!bumped.available) {
                    canTag = false
                    bumpSpin.warn(`Sin fuente de versión (${bumped.reason ?? 'no disponible'}) — omitiendo tag`)
                  } else {
                    await git.add(bumped.files)
                    await git.commit(`chore(${featureId}): bump ${tag}`)
                    bumpSpin.succeed(plan.action === 'normalize-up'
                      ? `Versión normalizada ${plan.current} → ${plan.version} (último tag ${plan.latest}); bump ${tag} commiteado`
                      : `Bump ${tag} commiteado`)
                  }
                } else if (plan.action === 'set') {
                  const set = await setVersion({ cwd, versioning, current: currentVersion, value: releaseValue })
                  if (!set.available) {
                    canTag = false
                    bumpSpin.warn(`Sin fuente de versión (${set.reason ?? 'no disponible'}) — omitiendo tag`)
                  } else {
                    await git.add(set.files)
                    await git.commit(`chore(${featureId}): set ${tag}`)
                    bumpSpin.succeed(`Versión ${set.previous} → ${set.version} (${tag}) commiteada`)
                  }
                } else {
                  // La versión ya fue incrementada a mano en el árbol. No se
                  // vuelve a bumpear: se commitea el archivo (si hace falta) y
                  // se crea un marcador vacío para que el tag sea verificable.
                  await git.add(currentVersion.files)
                  await git.raw(['commit', '--allow-empty', '-m', `chore(${featureId}): bump ${tag}`])
                  bumpSpin.succeed(`Versión ${plan.version} ya presente — marcador de bump commiteado`)
                }
              } catch (err) {
                if (/nothing to commit/i.test(err.message) && plan.action === 'bump') {
                  bumpSpin.succeed('Nada que commitear (bump ya commiteado antes)')
                } else {
                  bumpSpin.fail(`Bump commit falló: ${err.message}`)
                  console.log(chalk.yellow('  El PR ya está mergeado; el código está a salvo.'))
                  console.log(chalk.yellow('  Haz commit manual del bump y re-corre: harness approve merge'))
                  process.exit(1)
                }
              }

              if (canTag) {
                // A-19: el tag debe apuntar al commit LOCAL que contiene el bump y
                // el trabajo del ticket, no al HEAD remoto anterior. Se crea local y
                // se publica después de empujar la base.
                const sha = (await git.revparse(['HEAD'])).trim()
                const message = `${featureId}: ${ticket?.fields?.summary ?? featureId}`
                await git.raw(['tag', '-a', tag, sha, '-m', message])
                pendingTag = tag
                pendingTagSha = sha
                await writeMergeState(featureId, {
                  tag,
                  release: releaseRecord,
                  closure_pending: true,
                }, cwd).catch(() => {})
                console.log(chalk.green(`  ✓ Tag local ${tag} creado en ${sha.slice(0, 7)}`))
              }
            }
          }
        }
      } // else: fuente de versión

    } catch (err) {
      if (mergedThisRun) {
        // El squash ya quedó en origin/main. No reportarlo como "merge falló":
        // el pendiente es el cierre local (tag/bookkeeping/Done).
        closureFailure = err
        console.log(chalk.yellow(`\n  ⚠ El PR ya está mergeado, pero el cierre local falló: ${err.message}`))
        console.log(chalk.yellow('  El código está a salvo en la rama base.'))
        console.log(chalk.gray('  Completa tag/Done/bookkeeping y re-corre: harness approve merge (rerun idempotente).'))
        console.log(chalk.gray('  El feature sigue en in_progress en el tablero hasta entonces.\n'))
        process.exitCode = 1
      } else {
        // El código NO está verificado como mergeado: no marcar Done
        console.log(chalk.red(`\n✗ GitHub merge falló: ${err.message}`))
        console.log(chalk.yellow('  Resuelve el problema y re-corre: harness approve merge'))
        console.log(chalk.gray('  El feature queda en in_progress — NO se marcó Done.\n'))
        process.exit(1)
      }
    }
  } else {
    // Fallback: git merge local. Como approveCommand ya nos paró en la branch
    // del feature (auto-checkout), volver a base antes de mergear — si no,
    // el merge sería noop sobre sí misma.
    const base = baseBranch
    // Mismo hazard que el path GitHub: el run ensucia bookkeeping antes del
    // checkout — stash + pop inmediato (aquí no hay pull en medio).
    const { stashDirtyTree: stashPreBase } = await import('../git/branches.js')
    const preBaseStash = await stashPreBase(featureId, cwd).catch(() => ({ stashed: false }))
    const { popStashWithAutoResolve: popPreBase } = await import('../git/branches.js')
    try {
      await git.checkout(base)
      console.log(chalk.gray(`  [git] checkout ${base} para merge local`))
    } catch (err) {
      if (preBaseStash.stashed) {
        await popPreBase(cwd, { ticketId: featureId, match: preBaseStash.message ?? 'harness-auto-stash' }).catch(() => {})
      }
      console.log(chalk.red(`\n✗ No se pudo cambiar a ${base}: ${err.message}\n`))
      process.exit(1)
    }
    if (preBaseStash.stashed) {
      const popRes = await popPreBase(cwd, { ticketId: featureId, match: preBaseStash.message ?? 'harness-auto-stash' })
      if (!popRes.ok) {
        console.log(chalk.yellow(`  ⚠ Stash pre-checkout en conflicto tras checkout ${base}:`))
        console.log(chalk.gray(`    ${popRes.error}`))
        if ((popRes.autoResolved ?? []).length > 0) {
          console.log(chalk.gray(`    Auto-fusionado: ${popRes.autoResolved.join(', ')}`))
        }
        console.log(chalk.gray(`    git stash list  # resuélvelo a mano antes de mergear.`))
        process.exit(1)
      }
    }
    if (initialClosure.merged) {
      console.log(chalk.gray(`  ○ ${featureId} ya mergeado — sin repetir git merge`))
    } else {
      const spinner = ora('Executing git merge...').start()
      try {
        await git.merge([featureId])
        await writeMergeState(featureId, {
          merged: true, base_branch: base, closure_pending: true,
        }, cwd).catch(() => {})
        spinner.succeed('Git merge complete')
      } catch (err) {
        spinner.fail(`Git merge failed: ${err.message}`)
        console.log(chalk.yellow('Resolve conflicts manually (o aborta limpio y usa el flujo asistido):\n'))
        console.log(chalk.gray(`  git merge --abort   # volver al estado previo`))
        console.log(chalk.gray(`  harness recover ${featureId}   # reintenta con fusión automática de estado`))
        process.exit(1)
      }
    }
  }

  // Activar workflows n8n en producción
  const n8nWorkflows = harnessConfig.integrations?.n8n?.workflows ?? []
  if (n8nWorkflows.length) {
    console.log(chalk.cyan('\n── Activando workflows n8n en producción ──────────\n'))
    for (const wfId of n8nWorkflows) {
      await activateWorkflowPermanently(wfId, mcp).catch(err =>
        console.log(chalk.yellow(`  ⚠ ${wfId}: ${err.message}`))
      )
    }
  }

  // 9. Move to Done in Jira. `jira_done` es un flag del estado: solo se marca
  // con una transición exitosa o una lectura real de Jira. Un comentario de
  // fallback no inventa el estado (HC-22).
  // Si el estado local trae marcadores sin resolver (stash/merge previo con
  // resto manual), NO intentar transition/history: readList reventaría con
  // stack crudo DESPUÉS del merge exitoso (caso PRYE9Q2-258). Salida limpia y
  // re-ejecutable: el feature ya está mergeado, solo falta estado local.
  {
    const { filesWithConflictMarkers: scanState } = await import('../git/branches.js')
    const blocked = await scanState(cwd, ['feature_list.json']).catch(() => [])
    if (blocked.length > 0) {
      console.log(chalk.green(`\n  ${featureId} mergeado en GitHub ✓ (el código está a salvo)`))
      console.log(chalk.yellow('  Estado local pendiente: feature_list.json trae marcadores sin resolver.'))
      console.log(chalk.gray('    1. edita feature_list.json (conserva AMBAS entradas en conflicto)'))
      console.log(chalk.gray('    2. node -e "JSON.parse(require(\'fs\').readFileSync(\'feature_list.json\',\'utf8\'))"'))
      console.log(chalk.gray('    3. re-corre: harness approve merge   # completa Done + bookkeeping'))
      console.log(chalk.gray('  El feature queda en in_progress en el CLI hasta entonces — NO se perdió nada.\n'))
      process.exit(1)
    }
  }

  let jiraDone = closurePlan(await readMergeState(featureId, cwd).catch(() => null)).jiraDone
  if (jiraDone) {
    console.log(chalk.gray('  ○ Jira Done ya registrado — omitiendo transición'))
  } else {
    const jiraRes = await jiraTransition(featureId, 'done', 'Development complete', cwd)
    const completed = ['transition', 'comment_fallback', 'comment_only'].includes(jiraRes?.method)
    if (completed) {
      await writeMergeState(featureId, { jira_done: true, closure_pending: true }, cwd).catch(() => {})
      jiraDone = true
      if (jiraRes.method === 'transition') {
        console.log(chalk.green('  ✓ Jira: transición Done aplicada'))
      } else {
        console.log(chalk.yellow(
          '  ○ Jira: sin transición Done disponible — comentario registrado. ' +
          `jira_status queda como caché real${jiraRes.jira_status ? ` (${jiraRes.jira_status})` : ''}.`
        ))
      }
    } else {
      await writeMergeState(featureId, { jira_done: false, closure_pending: true }, cwd).catch(() => {})
      console.log(chalk.yellow(
        '  ⚠ Jira Done no se pudo registrar (ni transición ni comentario). ' +
        'El cierre queda pendiente y NO se inventa jira_status.'
      ))
      console.log(chalk.gray('    Re-corre: harness approve merge --resume-closure ' + featureId))
    }
  }

  const featBeforeDone = await getByJiraId(featureId, cwd).catch(() => null)
  if (jiraDone && !closureFailure && featBeforeDone?.status !== 'done') {
    await transition(featureId, 'done', cwd).catch(() => {})
  }
  if (jiraDone && !closureFailure) {
    await writeMergeState(featureId, { done: true, closure_pending: true }, cwd).catch(() => {})
    await markTicketDone(featureId, cwd).catch(() => {})
  }
  await appendHistory(
    `[harness approve merge] Gate 3 aprobado | ${featureId} | ` +
    `prev: ${featBeforeDone?.status ?? 'unknown'} → nuevo: done | ` +
    `jira_done: ${jiraDone} | ` +
    `${new Date().toISOString()} | ${process.env.USER ?? process.env.USERNAME ?? 'unknown'}`,
    cwd
  )

  if (jiraDone && promotionDecision?.accepted && promotionDecision.promoted !== true) {
    try {
      const { promoteToCore } = await import('../graphify/promote.js')
      const promoted = []
      for (const candidate of corePromotionCandidates) {
        const artifact = String(candidate.artifact ?? '').trim()
        if (!artifact) continue
        const text = await readFile(join(cwd, artifact), 'utf8').catch(() => '')
        const match = text.match(/^category:\s*(component|lesson|guideline|decision)\s*$/mi)
        const category = match?.[1]?.trim() || (candidate.classification === 'business_content' ? 'lesson' : 'guideline')
        // P-8: un guideline no genérico se promueve con scope proyecto; el
        // humano puede fijar el alcance con --applies-to (o el candidato ya lo trae).
        const appliesTo = String(options.appliesTo ?? '').trim() ||
          String(candidate.applies_to ?? '').trim() ||
          (category === 'guideline' ? 'project' : undefined)
        await promoteToCore(artifact, category, cwd, { approve: true, nonInteractive: true, appliesTo })
        promoted.push(candidate.id || candidate.capability)
      }
      if (promoted.length > 0) {
        const st = await readTicketState(featureId, cwd).catch(() => null) ?? {}
        await updateTicketState(featureId, {
          core_review: {
            ...(st.core_review ?? {}),
            promotion_decision: {
              ...promotionDecision,
              promoted: true,
              promoted_at: new Date().toISOString(),
              promoted_candidates: promoted,
            },
          },
        }, cwd).catch(() => {})
        console.log(chalk.green(`  ✓ Promovidos al core: ${promoted.join(', ')}`))
      }
    } catch (err) {
      console.log(chalk.yellow(`  ⚠ No se pudo promover al core automáticamente: ${err.message}`))
      console.log(chalk.gray('    Revisa y corre: harness promote <artefacto> --category <tipo> --approve\n'))
    }
  }

  if (jiraDone) {
    await updateCheckpoints('merge', cwd)
  } else {
    console.log(chalk.yellow('\n  ⚠ Gate 3 mergeado, pero el cierre Jira quedó pendiente.\n'))
  }

  // Cierre post-merge transaccional: si el bookkeeping falla se restaura el
  // snapshot previo y se guarda el journal local para el rerun idempotente.
  let closureRolledBack = false
  let rolledBackMergeState = null
  async function rollbackClosureFailure(err, bookkeepingAdd = []) {
    if (!closureSnapshot) return
    try {
      markLastCommandOutcome(cwd, featureId, 'closure_failed')
    } catch { /* best-effort */ }
    // Estado de resume: el cierre sigue pendiente y el bookkeeping NO está hecho.
    await writeMergeState(featureId, { bookkeeping: false, closure_pending: true }, cwd).catch(() => {})
    rolledBackMergeState = await readMergeState(featureId, cwd).catch(() => null)
    const after = await captureClosureSnapshot(cwd, featureId)
    const resumeEntries = diffClosureStates(closureSnapshot, after)
    await writeClosureJournal(cwd, featureId, {
      phase: 'failed',
      at: new Date().toISOString(),
      error: String(err?.message ?? err ?? 'bookkeeping failed').slice(0, 1000),
      merge_state: rolledBackMergeState,
      resume: { entries: resumeEntries },
    }).catch(() => {})
    try {
      if (bookkeepingAdd.length > 0) await git.raw(['reset', '-q', '--', ...bookkeepingAdd])
    } catch { /* best-effort */ }
    await restoreClosureSnapshot(cwd, featureId, closureSnapshot).catch(() => {})
    closureRolledBack = true
    void closureJournalState
  }

  // 10. Commit del bookkeeping: feature_list.json (status: done) + history.md
  // + CHECKPOINTS.md + TODOS los artefactos harness del ticket (impl,
  // qa_matrix, review, discovery, arch_diff, context, proposals). Esto se
  // hace en main (post-merge) para que el árbol quede limpio y el historial
  // del ticket quede guardado para análisis posterior: sin esto, cualquier
  // cambio de branch explota con "Your local changes would be overwritten"
  // (caso PRYE9Q2-53 → 54). Solo se agregan los archivos que existan y solo
  // los de ESTE ticket — jamás de otros tickets.
  // progress/current.md NO se commitea: es un puntero local de sesión (un
  // handoff por workspace) y fosilizarlo en main garantiza un choque de stash
  // en el próximo merge (handoff stale del ticket viejo vs handoff nuevo).
  // Si el pop del stash falló arriba, NO commitear: el árbol puede traer
  // marcadores de conflicto y quedarían fosilizados en main. Misma regla si
  // el bookkeeping trae marcadores de otra causa (agente, edición manual).
  const { filesWithConflictMarkers: scanBook } = await import('../git/branches.js')
  const bookkeepingCandidates = [
    join('progress', 'history.md'),
    'CHECKPOINTS.md',
    join('progress', featureId, 'state.json'),
    join('progress', featureId, 'qa_approval.json'),
    join('progress', featureId, 'impl.json'),
    join('progress', featureId, 'merge_state.json'),
    join('progress', featureId, 'qa_matrix.md'),
    join('progress', featureId, 'qa_matrix.json'),
    join('progress', featureId, 'qa_validation.json'),
    join('progress', featureId, 'review.json'),
    join('progress', featureId, 'discovery.md'),
    join('progress', featureId, 'discovery.json'),
    join('progress', featureId, 'arch_diff.md'),
    join('progress', featureId, 'context.md'),
    join('progress', featureId, 'proposals.md'),
    join('progress', featureId, 'roast.md'),
    join('progress', featureId, 'blocked.md'),
  ]
  const bookMarked = await scanBook(cwd, bookkeepingCandidates).catch(() => [])
  let closurePending = !jiraDone || Boolean(closureFailure)
  const bookNorm = (p) => String(p ?? '').replace(/\\/g, '/')
  const bookStatus = await git.status().catch(() => null)
  const ticketPrefix = `progress/${featureId}/`
  // Cualquier artefacto del ticket cuenta como bookkeeping pendiente, no solo
  // los nombres canónicos. Así un archivo nuevo (fails/, roast, custom) no
  // queda sucio mientras el CLI dice "ya registrado" (A-20).
  const bookDirty = (bookStatus?.files ?? [])
    .map(f => bookNorm(f.path))
    .some(path =>
      path === 'CHECKPOINTS.md' ||
      path === 'progress/history.md' ||
      (path.startsWith(ticketPrefix) &&
        !/^fails\/.*\.draft\.json$/.test(path.slice(ticketPrefix.length)))
    )
  const closureAtBook = closurePlan(await readMergeState(featureId, cwd).catch(() => null))
  if (closureAtBook.bookkeeping && !bookDirty && !closureAtBook.pending.includes('bookkeeping')) {
    console.log(chalk.gray('  ○ Bookkeeping ya registrado — omitiendo commit repetido'))
    closurePending = !jiraDone || Boolean(closureFailure)
  } else if (!preMainPopOk || bookMarked.length > 0) {
    if (bookMarked.length > 0) {
      console.log(chalk.yellow(`\n  ⚠ Bookkeeping omitido: marcadores de conflicto en ${bookMarked.join(', ')}.`))
    } else {
      console.log(chalk.yellow('\n  ⚠ Bookkeeping omitido: hay un stash sin restaurar con posibles marcadores.'))
    }
    closurePending = true
  } else {
    try {
      const bookkeepingSpin = ora('Commit de bookkeeping (feature_list, history, checkpoints, artefactos)...').start()
      // Purga de drafts: la entrada temporal de fail no se commitea ni queda.
      try {
        const { readdir, remove } = fsExtra
        const failsDir = join(cwd, 'progress', featureId, 'fails')
        for (const f of await readdir(failsDir).catch(() => [])) {
          if (f.endsWith('.draft.json')) await remove(join(failsDir, f)).catch(() => {})
        }
      } catch { /* best-effort */ }
      // El estado final entra en el mismo commit de bookkeeping: así el árbol
      // queda limpio y el rerun ve exactamente qué se cerró.
      await writeMergeState(featureId, { bookkeeping: true, closure_pending: !jiraDone }, cwd).catch(() => {})
      const bookkeepingFiles = []
      for (const f of bookkeepingCandidates) {
        if (await pathExists(join(cwd, f))) bookkeepingFiles.push(f)
      }
      // Incluye TODO progress/<T>/ (no solo los nombres canónicos): un
      // artefacto nuevo del ticket también debe quedar commiteado (A-20).
      const bookkeepingAdd = [...bookkeepingFiles]
      if (await pathExists(join(cwd, 'progress', featureId))) {
        // Los drafts de fail se purgan arriba; el resto del ticket se commitea.
        bookkeepingAdd.push(`progress/${featureId}`)
      }
      // D-6: el `command.end` debe quedar dentro del commit de bookkeeping.
      // Si el commit falla, el rollback restaura el snapshot y corrige el
      // outcome en el estado de resume (nunca queda ok en la timeline final).
      finishActiveTimelines(closurePending ? 1 : 0)
      await git.add(bookkeepingAdd)
      try {
        await git.commit(`chore(${featureId}): mark done - sync feature_list, history and harness artifacts`)
        bookkeepingSpin.succeed(`Bookkeeping commiteado (${bookkeepingFiles.length} archivo(s))`)
        await clearClosureJournal(cwd, featureId).catch(() => {})
      } catch (err) {
        if (/nothing to commit/i.test(err.message)) {
          bookkeepingSpin.succeed('Bookkeeping ya estaba commiteado')
          await clearClosureJournal(cwd, featureId).catch(() => {})
        } else {
          bookkeepingSpin.fail(`Bookkeeping commit falló: ${err.message}`)
          await rollbackClosureFailure(err, bookkeepingAdd)
          console.log(chalk.yellow('  Se restauró el árbol previo al cierre (sin archivos staged); el cierre quedó pendiente.'))
          console.log(chalk.gray('  Re-corre: harness approve merge ' + featureId + ' --resume-closure\n'))
          closurePending = true
        }
      }
    } catch (err) {
      console.log(chalk.yellow(`  ⚠ Bookkeeping commit skipped: ${err.message}`))
      await rollbackClosureFailure(err, bookkeepingAdd)
      closurePending = true
    }
  }

  // A-19/A-21: publicar la base y el tag antes de declarar Done. Si el push
  // falla, el cierre queda pendiente y no se marca el ticket como Done.
  if (!closurePending) {
    try {
      const remotes = await git.getRemotes(true).catch(() => [])
      const hasOrigin = remotes.some(r => r.name === 'origin')
      if (hasOrigin) {
        await git.push('origin', baseBranch)
        if (pendingTag) {
          await git.push('origin', `refs/tags/${pendingTag}`)
          const localTag = (await git.raw(['rev-parse', '--verify', `refs/tags/${pendingTag}^{}`]).catch(() => '')).trim()
          if (pendingTagSha && localTag !== pendingTagSha) {
            throw new Error(`tag local ${pendingTag} apunta a ${localTag || '(vacío)'}, esperado ${pendingTagSha}`)
          }
          const remoteTagPeeled = (await git.raw(['ls-remote', 'origin', `refs/tags/${pendingTag}^{}`]).catch(() => '')).trim()
          const remoteTag = remoteTagPeeled ||
            (await git.raw(['ls-remote', 'origin', `refs/tags/${pendingTag}`]).catch(() => '')).trim()
          if (pendingTagSha && !remoteTag.startsWith(pendingTagSha)) {
            throw new Error(`tag remoto ${pendingTag} no apunta a ${pendingTagSha}`)
          }
          console.log(chalk.green(`  ✓ Tag ${pendingTag} publicado en ${pendingTagSha?.slice(0, 7) ?? 'commit local'}`))
        }
      } else if (pendingTag) {
        // Sin origin (proyecto local): el tag local es la fuente de verdad.
        const localTag = (await git.raw(['rev-parse', '--verify', `refs/tags/${pendingTag}^{}`]).catch(() => '')).trim()
        if (!localTag || (pendingTagSha && localTag !== pendingTagSha)) {
          throw new Error(`tag local ${pendingTag} no apunta al commit esperado`)
        }
        console.log(chalk.gray(`  ○ Sin origin: tag local ${pendingTag} verificado en ${localTag.slice(0, 7)}`))
      }
    } catch (err) {
      closurePending = true
      console.log(chalk.yellow(`  ⚠ No se pudo publicar base/tag en origin: ${err.message}`))
      console.log(chalk.gray('  El cierre queda pendiente; re-corre harness approve merge --resume-closure.'))
    }
  }

  if (closurePending) {
    // No declarar Done si el cierre local quedó pendiente: el merge está en
    // origin/main, pero el tablero/tag/bookkeeping todavía no son consistentes.
    // Si hubo rollback transaccional, no volver a ensuciar archivos tracked:
    // el journal local conserva el estado pendiente para el rerun.
    if (!closureRolledBack) {
      await writeMergeState(featureId, { closure_pending: true }, cwd).catch(() => {})
    }
    const currentMerge = closureRolledBack
      ? rolledBackMergeState
      : await readMergeState(featureId, cwd).catch(() => null)
    console.log(chalk.yellow(`\n  ${closureMessage(currentMerge, { featureId })}`))
    console.log(chalk.gray('  Resuelve lo indicado y re-corre el comando de arriba.\n'))
    process.exitCode = 1
  } else {
    if (jiraDone) displayGateSuccess('merge')
    // Cierre del puntero de sesión: current.md queda con el handoff del reviewer
    // del ticket recién mergeado (stale — el ticket ya está Done). Se reemplaza
    // por un marcador neutro para que ningún agente retome esa tarea y para que
    // el próximo stash/pop no arrastre contenido de un ticket muerto. No se
    // commitea (ver arriba): es estado local, el próximo start/approve lo
    // sobrescribe.
    await writeCurrent(
      SESSION_BEHAVIOR +
      `# Done: ${featureId} mergeado a ${baseBranch}\n\n` +
      `No hay tarea activa. El ticket ${featureId} está Done.\n\n` +
      `Para empezar otro ticket: \`harness start <TICKET-ID>\`.\n`,
      cwd
    ).catch(() => {})

    // Limpieza segura: solo stashes del CLI ya contenidos en HEAD o duplicados.
    // Nunca aplica, reemplaza ni borra archivos del working tree.
    const { pruneHarnessStashes, formatPruneResult } = await import('../git/stashPrune.js')
    const pruned = await pruneHarnessStashes(cwd, { requireClean: true }).catch(() => null)
    if (pruned && pruned.dropped.length > 0) {
      console.log(chalk.gray('  [git] stashes del CLI redundantes:'))
      for (const line of formatPruneResult(pruned)) console.log(chalk.gray(`    ${line}`))
    }

    console.log(chalk.green(`  ${featureId} is Done! 🎉\n`))
  }
}

async function updateCheckpoints(gate, cwd) {
  const path = join(cwd, 'CHECKPOINTS.md')
  if (!await pathExists(path)) return
  const content = await readFile(path, 'utf8')
  const date = localDate()
  const user = process.env.USER ?? process.env.USERNAME ?? 'unknown'
  const gateLabel = gate === 'docs' ? 'Docs' : gate === 'tests' ? 'Tests' : 'Merge'
  // Formato real: | Docs | harness approve docs | 2026-09-04 | ggrom |
  // (el patrón anterior con em-dash nunca matcheaba → fechas jamás se actualizaban)
  const updated = content.replace(
    new RegExp(`(\\|\\s*${gateLabel}\\s*\\|[^\\n]*?\\|\\s*)[^|\\n]+?(\\s*\\|\\s*)[^|\\n]+?(\\s*\\|)`),
    `$1${date}$2${user}$3`
  )
  await writeFile(path, updated, 'utf8')
}