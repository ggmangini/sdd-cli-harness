import chalk from 'chalk'
import ora from 'ora'
import simpleGit from 'simple-git'
import { createHash } from 'crypto'
import fsExtra from 'fs-extra'
const { pathExists, readFile } = fsExtra
import { loadConfig, resolveProjectRoot } from '../config/loader.js'
import { getActive, upsertFeature, markDiscoveryDone, transition, getByJiraId, readList } from '../state/featureList.js'
import {
  ensureTicketState,
  setTicketStatus,
  setGate,
  ticketStatePath,
  readTicketState,
  updateTicketState,
} from '../state/ticketState.js'
import { writeContextTree, appendHistory, writeCurrent, SESSION_BEHAVIOR } from '../state/progress.js'
import { openQuestionsHandoff } from '../state/questions.js'
import { initJiraClient, getTicket, getChildren, createIssue, resolveIssueType, addComment, addIssueLink } from '../jira/client.js'
import { extractAdfText as extractTextFromAdf } from '../jira/adf.js'
import { validateTickets } from '../jira/validator.js'
import { cleanStaleBlockedLabel } from '../jira/labels.js'
import { transition as jiraTransition } from '../jira/transitions.js'
import { runDiscovery } from '../discovery/runner.js'
import { readDiscoverySummary } from '../discovery/validator.js'
import { validateReuseAssessment } from '../qa/reuseContract.js'
import { ensureGraphifyContextResult, appendGraphifyContextToCurrent } from '../graphify/handoff.js'
import { checkNewIntegrations } from '../integrations/detector.js'
import { promptIntegrationAction, runIntegrationWizard } from '../integrations/wizard.js'
import { detectArchitecturalImpact, requestArchitectDiff } from '../architecture/detector.js'
import {
  parseArchWorkItem,
  archWorkItemDecisionPending,
  validateArchWorkItem,
  archWorkItemLabels,
  archWorkItemDescription,
} from '../architecture/workItem.js'
import { runPlanningMode } from '../discovery/planning.js'
import { waitForAgentFilesLoop, timeoutMin } from '../gates/agentWait.js'
import { trackCommand } from '../runtime/ticketTimeline.js'
import { checkoutTicketBranch, logCheckout, restoreCurrentBranchStash, resolveBaseBranch, resolveBranchSource, checkBaseBranch } from '../git/branches.js'
import { askChoice, hasInteractiveTTY, isNonInteractive, isNoWait, readDecision, MissingDecisionError, printCheckpointFromError, printPendingCheckpoint } from '../cli/prompt.js'
import { join } from 'path'
import { writeSpecsSafely, SPEC_FILES, contentHash } from '../specs/writer.js'
import { checkAgentPrompts } from '../scaffold/agentArtifacts.js'
import { readToolingManifest } from '../project/tooling.js'
import { findTicketOverlap, overlapsForTicket, formatOverlapLine } from '../project/overlap.js'
import { formatTicketBranchSummary } from '../state/ticketContext.js'
import { parseTrackedDirtyFiles, formatProjectChangesNotice } from '../git/projectChanges.js'

export async function startCommand(ticketId, options = {}) {
  let cwd = process.cwd()
  const spinner = ora('Loading configuration...').start()

  try {
    const root = await resolveProjectRoot(cwd)
    if (root && root !== cwd) {
      console.log(chalk.yellow(`  [harness] cwd sin proyecto — operando en raíz: ${root}`))
      cwd = root
    }
    const { harness, mcp } = await loadConfig(cwd)
    initJiraClient(mcp)
    trackCommand('start', ticketId, cwd)
    spinner.succeed('Configuration loaded')
    const noWait = options.wait === false
    // --yes / --no-wait solo fijan defaults SEGUROS fuera de los gates:
    // integraciones (saltar) y planificación (manual). La matriz, los TCs y
    // el merge nunca se autoaprueban.
    if (options.yes || noWait) {
      if (options.integrations === undefined) options.integrations = 'S'
      if (options.planning === undefined) options.planning = 'M'
    }
    const budgetMs = () => timeoutMin(options) * 60 * 1000
    // Banner diagnóstico: el CLI opera sobre el cwd — si corres desde otro
    // directorio ve otro proyecto/estado y el flujo diverge en silencio.
    console.log(chalk.gray(`  [harness] proyecto: ${harness.project?.jira_project ?? '?'} @ ${cwd}`))

    // A-06: la config compartida nunca se stashea. Si está modificada sin
    // commitear, start no debe crear una rama con una base ambigua: primero
    // se commitea la config. Untracked solo se avisa (el checkout ya la
    // protege y no existe en ninguna rama todavía).
    try {
      const g = simpleGit(cwd)
      if (await g.checkIsRepo().catch(() => false)) {
        const trackedStatus = (await g.raw(['status', '--porcelain', '--untracked-files=no']).catch(() => '')).trim()
        const dirtyFiles = parseTrackedDirtyFiles(trackedStatus)
        const configStatus = (await g.raw(['status', '--porcelain', '--', 'harness.config.json']).catch(() => '')).trim()
        if (dirtyFiles.includes('harness.config.json')) {
          console.log(chalk.red(
            '\n✗ harness.config.json tiene cambios sin commitear. ' +
            'Es config compartida y no se stashea; start no puede elegir una base fiable.'
          ))
          console.log(chalk.yellow(
            '  Si el cambio es de proyecto/base, integralo en la base con: ' +
            'harness base commit harness.config.json\n' +
            '  (sirve igual para cualquier archivo de proyecto: docs, compose, dependencias, etc.)\n' +
            '  Si es un override local, movelo a harness.config.local.json. Luego re-corre: ' +
            `harness start ${ticketId}\n`
          ))
          process.exit(1)
        }
        if (configStatus.startsWith('??')) {
          console.log(chalk.yellow('  ⚠ harness.config.json no está trackeado; commítealo antes del primer merge'))
        }
        const otherDirty = dirtyFiles.filter(file => file !== 'harness.config.json')
        if (otherDirty.length > 0) {
          console.log(chalk.yellow(
            '\n' + formatProjectChangesNotice(otherDirty, {
              baseBranch: harness?.project?.base_branch || 'main',
            }) + '\n'
          ))
        }
      }
    } catch { /* sin git: start sigue sin la comprobación */ }

    // A-16: resumen mínimo al arrancar. No usa la guarda de checkout porque
    // start puede crear la branch; solo muestra dónde está y qué va a iniciar.
    try {
      const g = simpleGit(cwd)
      if (await g.checkIsRepo().catch(() => false)) {
        const current = (await g.revparse(['--abbrev-ref', 'HEAD']).catch(() => '')).trim() || '(sin git)'
        const branches = (await g.branchLocal().catch(() => ({ all: [] }))).all
        console.log(formatTicketBranchSummary({
          currentBranch: current,
          feature: { jira_id: ticketId },
          expectedBranch: ticketId,
          branchMatches: current === ticketId,
          branchExists: branches.includes(ticketId),
        }, {
          ticketLabel: 'Ticket a iniciar',
          allowMissingBranch: true,
          expectCheckout: true,
        }))
      }
    } catch { /* sin git: start sigue */ }

    // Deriva de prompts: si el rol cambió en el CLI, avisar antes de que los
    // subagentes lean el contrato viejo. Solo si el proyecto ya tiene prompts.
    if (await pathExists(join(cwd, '.harness', 'agents', 'prompts'))) {
      const toolingManifest = await readToolingManifest(cwd).catch(() => null)
      const drift = await checkAgentPrompts(cwd, {
        contextDocs: harness.project?.context_docs,
        contextDocsByRole: harness.project?.context_docs_by_role,
        docMaintenance: harness.project?.doc_maintenance,
        docContracts: harness.project?.doc_contracts,
        promptOverrides: harness.project?.prompt_overrides,
        manifestHashes: toolingManifest?.hashes ?? {},
      }).catch(() => null)
      if (drift && drift.different.length > 0) {
        console.log(chalk.yellow(
          `  ⚠ ${drift.different.length} prompt(s) de agente difieren del CLI ` +
          `(disco vs generado). Revisa con: harness regenerate-agents --check`
        ))
      }
    }

    // ── 1. Check no active in_progress feature ─────────────────────────────
    const active = await getActive(cwd)
    if (active && active.status === 'in_progress' && active.jira_id !== ticketId) {
      console.log(chalk.red(
        `\n✗ Cannot start ${ticketId}: ${active.jira_id} is currently ${active.status}.\n` +
        `  Run: ${chalk.cyan('harness pause')} or complete it first.\n`
      ))
      process.exit(1)
    }
    if (active && ['in_progress', 'discovering'].includes(active.status) && active.jira_id === ticketId) {
      console.log(chalk.gray(`  [harness] reanudando ${ticketId} (${active.status}) para completar/corregir su flujo`))
    }
    // Un ticket en discovering distinto (p. ej. un Epic padre esperando hijos)
    // no bloquea: se pausa por la transición oficial para que el tablero quede
    // con un solo activo y el descubrimiento sea reanudable (CLI-02).
    if (active && active.status === 'discovering' && active.jira_id !== ticketId) {
      const { pauseFeature } = await import('../state/featureList.js')
      await pauseFeature(active.jira_id, cwd)
      console.log(chalk.yellow(
        `  ⚠ ${active.jira_id} estaba en discovering y se pausó automáticamente para iniciar ${ticketId}.\n` +
        `    Retomalo cuando corresponda con: harness resume ${active.jira_id}\n`
      ))
    }

    // P2: solapamiento advisory entre tickets paused/in_progress. No bloquea.
    try {
      const features = await readList(cwd)
      const overlaps = overlapsForTicket(await findTicketOverlap(features, cwd), ticketId)
      if (overlaps.length > 0) {
        console.log(chalk.yellow('  ⚠ Posible solapamiento con otros tickets (no bloquea):'))
        for (const overlap of overlaps) {
          console.log(chalk.yellow(`    ${formatOverlapLine(overlap)}`))
        }
      }
    } catch { /* best-effort */ }

    // Resume: detectar estado previo para no repetir pasos ya completados.
    // Se registra qué ve el CLI para que un run en directorio equivocado o con
    // estado inesperado sea evidente en la salida en vez de divergir en silencio.
const _existingFeature = await getByJiraId(ticketId, cwd)
console.log(chalk.gray(
  `  [harness] estado local de ${ticketId}: ` +
  (_existingFeature
    ? `status=${_existingFeature.status}, discovery_done=${_existingFeature.discovery_done}`
    : `sin registro en feature_list.json`)
))

if (_existingFeature?.discovery_done === true) {
  console.log(chalk.gray(`  [resume] Discovery completado para ${ticketId} — continuando desde post-discovery`))
  await runPostDiscovery(ticketId, harness, cwd, options)
  return
}

  const _discMd   = join(cwd, 'progress', ticketId, 'discovery.md')
  const _discJson = join(cwd, 'progress', ticketId, 'discovery.json')
const _hasMd   = await pathExists(_discMd)
const _hasJson = await pathExists(_discJson)
console.log(chalk.gray(`  [harness] archivos discovery: md=${_hasMd}, json=${_hasJson}`))
if (_hasMd && _hasJson) {
  console.log(chalk.gray(`  [resume] Archivos de discovery encontrados para ${ticketId} — continuando desde post-discovery`))
  await runPostDiscovery(ticketId, harness, cwd, options)
  return
}

if (_hasMd) {
  console.log(chalk.yellow(`\n⚠ Discovery incompleto para ${ticketId}`))
  console.log(chalk.gray(`  El agente escribió discovery.md pero no el JSON (progress/${ticketId}/).`))
  if (noWait) {
    console.log(chalk.cyan(`  Pide al agente discovery que complete progress/${ticketId}/discovery.json`))
    console.log(chalk.cyan(`  Luego corre: harness start ${ticketId}\n`))
    return
  }
  console.log(chalk.cyan(`  Esperando a que complete progress/${ticketId}/discovery.json...\n`))
  const { maybeSpawnAgent: spawnDiscFix } = await import('../agents/runner.js')
  const spawnDiscFixRes = await spawnDiscFix({ cwd, timeoutMs: budgetMs(), expectFiles: [`progress/${ticketId}/discovery.json`] })
  if (!await waitForAgentFilesLoop([`progress/${ticketId}/discovery.json`], cwd, budgetMs(), 'discovery', { workerSpawned: spawnDiscFixRes.spawned })) {
    console.log(chalk.cyan(`  Luego corre: harness start ${ticketId}\n`))
    return
  }
  await runPostDiscovery(ticketId, harness, cwd, options)
  return
}
console.log(chalk.gray(`  [harness] ruta fresh: sin estado ni archivos previos — discovery desde cero`))

    // ── 2. Download ticket ──────────────────────────────────────────────────
    spinner.start(`Fetching ${ticketId} from Jira...`)
    const ticket = await getTicket(ticketId)
    const children = await getChildren(ticketId)
    spinner.succeed(`Fetched ${ticketId}: ${ticket.fields.summary}`)

    // Estado durable antes de tocar branch/discovery: si el proceso se
    // interrumpe, el ticket no se pierde y el rerun reanuda desde state.json.
    const existingState = await ensureTicketState(ticketId, { cwd }).catch(() => null)
    if (existingState) {
      console.log(chalk.gray(
        `  [harness] state.json: ${ticketStatePath(ticketId, cwd).replace(cwd, '.')} ` +
        `(status=${existingState.status})`
      ))
    }

    // ── 3. Crear/parar en la branch del ticket (ANTES de escribir estado:
    // el upsert del paso 3b ensucia feature_list.json). Con árbol sucio de
    // otro ticket sin mergear NO se falla: stash automático (se restaura al
    // volver a la branch origen) y checkout — igual que approve/fail/unblock.
    // Prevención: fetch + crear desde origin/<base> fresco para no arrancar
    // desactualizado (causa raíz de PRs con conflictos como el #7).
    // checkoutTicketBranch restaura el trabajo pendiente de la rama destino
    // después del checkout (hacerlo antes aplicaba el stash sobre la rama
    // equivocada y generaba un stash nuevo "dirty on <base>").
    // Primero se recupera lo que quedó pendiente de ESTA rama, para no
    // apilar un stash nuevo encima de otro sin restaurar.
    await restoreCurrentBranchStash(cwd).catch(() => {})
    let freshRef = null
    try {
      const simpleGit = (await import('simple-git')).default
      const g = simpleGit(cwd)
      if (await g.checkIsRepo().catch(() => false)) {
        if (harness.project?.merge_policy === 'pr') {
          const remotes = await g.getRemotes(true).catch(() => [])
          if (!remotes.some(remote => remote.name === 'origin')) {
            console.log(chalk.yellow(
              '  ⚠ merge_policy=pr pero no hay remoto origin: el PR no podrá crearse. ' +
              'Configúralo con harness setup.'
            ))
          }
        }
        await g.fetch('origin').catch(() => {})
        const branches = await g.branchLocal().catch(() => null)
        const base = branches
          ? resolveBaseBranch(branches, harness.project?.base_branch)
          : (harness.project?.base_branch || 'main')
        // A-02: si la base configurada no es el default real del remoto, no
        // se crea la rama desde una referencia equivocada/inexistente.
        if (harness.project?.base_branch) {
          const baseCheck = await checkBaseBranch(cwd, harness.project.base_branch)
          if (!baseCheck.ok) {
            console.log(chalk.red(`\n✗ No se crea la rama ${ticketId}: ${baseCheck.message}`))
            console.log(chalk.yellow(
              '  Declarala con: harness setup  ' +
              '(decide si adoptar el default real del remoto; setup no pisa una base ya decidida).\n'
            ))
            process.exit(1)
          }
        }
        const hasOrigin = Boolean(await g.raw(['rev-parse', '--verify', `origin/${base}`]).catch(() => null))
        const aheadRaw = await g.raw(['rev-list', '--count', `origin/${base}..${base}`]).catch(() => '0')
        const behindRaw = await g.raw(['rev-list', '--count', `${base}..origin/${base}`]).catch(() => '0')
        const decision = resolveBranchSource({
          baseBranch: base,
          configured: options.branchSource ?? harness.project?.branch_source ?? 'local',
          localAhead: parseInt(String(aheadRaw).trim(), 10) || 0,
          localBehind: parseInt(String(behindRaw).trim(), 10) || 0,
          hasOrigin,
          requireCleanBase: harness.project?.require_clean_base !== false,
        })
        if (decision.blocked) {
          console.log(chalk.red(`\n✗ No se crea la rama ${ticketId}: ${decision.reason}`))
          console.log(chalk.yellow(
            `  Elige explícitamente: harness start ${ticketId} --branch-source local ` +
            `(incluye tus commits) u --branch-source origin (ignora los locales).\n`
          ))
          process.exit(1)
        }
        if (decision.warning) console.log(chalk.yellow(`  ⚠ ${decision.warning}`))
        freshRef = decision.source === 'origin' ? `origin/${base}` : null
      }
    } catch { /* sin red: base local como antes */ }
    try {
      const checkoutResult = await checkoutTicketBranch(ticketId, cwd, freshRef, harness.project?.base_branch)
      logCheckout(checkoutResult)
      const missingPaths = []
      for (const rel of harness.project?.required_paths ?? []) {
        if (!await pathExists(join(cwd, rel))) missingPaths.push(rel)
      }
      if (missingPaths.length > 0) {
        throw new Error(
          `la branch ${ticketId} no tiene el árbol completo; faltan: ${missingPaths.join(', ')}. ` +
          'Actualizá la branch con la base o configurá project.required_paths correctamente.'
        )
      }
    } catch (err) {
      // Fatal: seguir en la branch equivocada contamina otro branch con el
      // trabajo y el estado de este ticket — salir antes de escribir nada.
      // (Con stash automático arriba, esto ya solo falla por conflictos
      // reales de checkout, no por dirty tree normal.)
      console.log(chalk.red(`\n✗ No se pudo cambiar a la branch ${ticketId}: ${err.message}`))
      console.log(chalk.yellow('  Resuelve el conflicto y re-corre: harness start ' + ticketId + '\n'))
      process.exit(1)
    }

    // ── 3b. Defensive cleanup of stale harness:blocked ──────────────────────
    await upsertFeature({
      id:            ticketId,
      name:          ticket.fields.summary,
      jira_id:       ticketId,
      jira_status:   ticket.fields.status.name,
      ticket_type:   ticket.fields.issuetype.name,
      harness_labels: ticket.fields.labels ?? [],
      status:        'pending',
      discovery_done: false,
      blocked_reason: null,
      jira_bug_id:   null,
      test_cases:    [],
    }, cwd)

    // Obtener status real después del upsert (upsertFeature preserva el status existente)
    let featureAfterUpsert = await getByJiraId(ticketId, cwd)
    // Discovery es un estado activo: la branch ya está creada y el agente va a
    // trabajar. Sin esto, `harness status` muestra "sin features" mientras el
    // subagente de discovery corre.
    if (featureAfterUpsert?.status === 'pending') {
      await transition(ticketId, 'discovering', cwd)
      featureAfterUpsert = await getByJiraId(ticketId, cwd)
    }
    await setTicketStatus(ticketId, featureAfterUpsert?.status ?? 'pending', cwd).catch(() => {})
    await cleanStaleBlockedLabel(ticketId, featureAfterUpsert?.status ?? 'pending', cwd)

    // ── 4. Validate ticket structure ────────────────────────────────────────
    spinner.start('Validating ticket structure...')
    const allTickets = [ticket, ...children]
    const validations = validateTickets(allTickets)
    const invalid = validations.filter(v => !v.valid)

    if (invalid.length > 0) {
      spinner.fail('Ticket structure validation failed')
      console.log(chalk.red('\nFix the following issues in Jira before continuing:\n'))
      for (const v of invalid) {
        console.log(chalk.red(`  ${v.id} (${v.type}):`))
        v.errors.forEach(e => console.log(chalk.red(`    - ${e}`)))
      }
      process.exit(1)
    }
    spinner.succeed('Ticket structure valid')

    // ── 5. Build Context Tree ───────────────────────────────────────────────
    spinner.start('Building context tree...')
    const tree = buildContextTree(ticket, children)
    await writeContextTree(ticketId, tree, cwd)
    spinner.succeed('Context tree built')

    // ── 6. Check if planning or coordination mode ───────────────────────────
    const hasChildren = children.length > 0
    const typeName = ticket.fields.issuetype.name.toLowerCase()
    const isPlanningType = typeName.includes('epic')

    if (isPlanningType && !hasChildren) {
      // Planning mode — need agent to propose decomposition
      console.log(chalk.cyan(`\n📋 ${ticketId} has no children. Entering planning mode...\n`))
      const proposalsPath = join(cwd, 'progress', ticketId, 'proposals.md')
      const result = await runPlanningMode(ticket, proposalsPath, cwd, options)
      if (result.mode === 'manual') {
        console.log(chalk.yellow('Waiting for manual ticket creation. Run harness scan when ready.\n'))
        return
      }
    }

    if (isPlanningType && hasChildren) {
      // Coordination mode — show tree and let user pick
      console.log(chalk.cyan('\n🗂  Coordination Mode — existing children:\n'))
      console.log(tree)
      await handleCoordinationMode(ticket, children, cwd, options)
      return
    }

    // ── 7. Run Discovery ────────────────────────────────────────────────────
    await writeCurrent('', cwd)
    await runDiscovery(ticket, hasChildren, cwd, Object.keys(harness?.project?.versioning?.targets ?? {}))

    // ── 7b. Inyectar Graphify context en current.md (antes del agente) ──────
    const graphifyQueryText = [
    ticket.fields.summary ?? '',
    ticket.fields.description
      ? extractTextFromAdf(ticket.fields.description)
      : '',
    ].join(' ').trim()

  const graphifyCtx = await ensureGraphifyContextResult({
    ticketId,
    cwd,
    queryText: graphifyQueryText,
    ticketType: ticket.fields.issuetype.name,
    labels: ticket.fields.labels ?? [],
    projectId: harness.project?.jira_project ?? '',
    config: harness,
    refresh: true,
    enabled: harness.graphify?.enabled !== false,
    contextConfig: harness.graphify?.context ?? {},
    ensureOnStart: harness.graphify?.ensure_on_start === true,
  })
  if (graphifyCtx.status === 'ready' || graphifyCtx.status === 'partial') {
    await appendGraphifyContextToCurrent(ticketId, cwd)
    const extra = graphifyCtx.status === 'partial' ? ' (parcial)' : ''
    console.log(chalk.gray(`  [Graphify] Contexto inyectado en current.md${extra}`))
  } else if (graphifyCtx.status === 'empty') {
    await appendGraphifyContextToCurrent(ticketId, cwd)
    console.log(chalk.gray('  [Graphify] Consulta ejecutada sin resultados (no es un fallo).'))
  } else if (graphifyCtx.status !== 'disabled') {
    await appendGraphifyContextToCurrent(ticketId, cwd)
    console.log(chalk.yellow(
      `  ⚠ [Graphify] ${graphifyCtx.status}: no se pudo verificar el contexto. ` +
      'No significa "sin contexto"; el flujo continúa.'
    ))
    for (const error of graphifyCtx.errors ?? []) {
      console.log(chalk.gray(`    - ${error.code}: ${error.message}`))
    }
  }

    // Hasta post-discovery en el mismo run: esperar al agente y continuar
    // (antes soltaba aquí y obligaba a re-correr)
    if (noWait) {
      console.log(chalk.cyan(`\n→ Instrucciones escritas en progress/current.md`))
      console.log(chalk.cyan(`  Ejecuta el agente discovery, luego corre: harness start ${ticketId}\n`))
      process.exit(0)
    }
    const discFiles = [`progress/${ticketId}/discovery.md`, `progress/${ticketId}/discovery.json`]
    const { maybeSpawnAgent: spawnDisc } = await import('../agents/runner.js')
    const spawnDiscRes = await spawnDisc({ cwd, timeoutMs: budgetMs(), expectFiles: discFiles })
    if (!await waitForAgentFilesLoop(discFiles, cwd, budgetMs(), 'discovery', { workerSpawned: spawnDiscRes.spawned })) {
      console.log(chalk.cyan(`  Ejecuta el agente discovery, luego corre: harness start ${ticketId}\n`))
      return
    }
    await runPostDiscovery(ticketId, harness, cwd, options)
    return


  } catch (err) {
    if (err?.name === 'InteractiveRequiredError') {
      spinner.stop()
      printCheckpointFromError(err, {
        gate: 'Start',
        artifact: `progress/${ticketId}/`,
      })
      process.exit(3)
    }
    spinner.fail(err.message)
    if (err?.name === 'MissingDecisionError') {
      console.log(chalk.yellow('  Usa la flag indicada (o su variable de entorno) y re-corre.\n'))
    }
    process.exit(1)
  }
}

// ─── Post-discovery steps (first run and resume) ─────────────────────────────

async function runPostDiscovery(ticketId, harness, cwd, options = {}) {
  await ensureTicketState(ticketId, { cwd }).catch(() => {})
  // Contexto Graphify del ticket: se cachea una vez y lo consumen los
  // handoffs de arquitecto, QA, programador, reviewer y fail.
  const ticketForCtx = await getTicket(ticketId).catch(() => null)
  const graphifyQuery = [
    ticketForCtx?.fields?.summary ?? ticketId,
    ticketForCtx?.fields?.description ? extractTextFromAdf(ticketForCtx.fields.description) : '',
  ].join(' ').trim()
  const graphifyCtxPost = await ensureGraphifyContextResult({
    ticketId,
    cwd,
    queryText: graphifyQuery,
    ticketType: ticketForCtx?.fields?.issuetype?.name ?? 'task',
    labels: ticketForCtx?.fields?.labels ?? [],
    projectId: harness.project?.jira_project ?? '',
    config: harness,
    enabled: harness.graphify?.enabled !== false,
    contextConfig: harness.graphify?.context ?? {},
    ensureOnStart: harness.graphify?.ensure_on_start === true,
  }).catch(() => null)
  if (graphifyCtxPost && ['degraded', 'unavailable'].includes(graphifyCtxPost.status) &&
      process.env.HARNESS_GRAPHIFY_BEST_EFFORT !== '1') {
    console.log(chalk.yellow(
      `\n  ⏸ Graphify quedó ${graphifyCtxPost.status}: no se generan specs con contexto no verificado.`
    ))
    for (const err of graphifyCtxPost.errors ?? []) {
      console.log(chalk.yellow(`    - ${err.code ?? 'error'}: ${err.message ?? 'sin detalle'}`))
    }
    console.log(chalk.cyan(
      `\n  Revisa Graphify (harness doctor / graphify-query) y re-corre: harness start ${ticketId}\n` +
      '  Si querés continuar en modo best-effort explícito: HARNESS_GRAPHIFY_BEST_EFFORT=1\n'
    ))
    process.exitCode = 2
    return
  }

  // ── 7c. Detectar nuevas integraciones
  const discoverySummary = await readDiscoverySummary(ticketId, cwd)
  if (discoverySummary) {
    const reuseErrors = validateReuseAssessment(discoverySummary)
    if (reuseErrors.length > 0) {
      throw new Error(
        `Discovery reuse contract inválido:\n` +
        reuseErrors.map(error => `  - ${error}`).join('\n') +
        `\nCorrige progress/${ticketId}/discovery.json (reference/extend/refactor/new) y re-corre.`
      )
    }
    const { hasNew, unconfigured } = await checkNewIntegrations(discoverySummary, cwd)
    if (hasNew) {
      const action = await promptIntegrationAction(unconfigured, options)
      if (action === 'C') {
        if (isNonInteractive(options) || !hasInteractiveTTY()) {
          console.log(chalk.yellow(
            '\n  Configurar integraciones requiere credenciales y una interfaz interactiva.\n' +
            '  Edita mcp.config.json y re-corre el comando.\n'
          ))
          process.exit(0)
        }
        for (const integration of unconfigured) {
          await runIntegrationWizard(integration, cwd)
        }
      } else if (action === 'X') {
        console.log(chalk.yellow('\nFlujo cancelado. Actualiza el ticket en Jira.\n'))
        return
      }
    }
  }

  // 7c-bis. Preguntas blocks_progress: no se avanza a arquitectura/specs
  // hasta que estén respondidas/consumidas.
  {
    const { collectQuestions } = await import('../state/questions.js')
    const questionView = await collectQuestions(ticketId, cwd).catch(() => ({ open: [] }))
    const blocking = (questionView.open ?? []).filter(q => q?.impact === 'blocks_progress')
    if (blocking.length > 0) {
      console.log(chalk.yellow(`\n  ⏸ Hay ${blocking.length} pregunta(s) con impact=blocks_progress sin resolver:`))
      for (const q of blocking) {
        console.log(chalk.yellow(`    - ${q.id ?? ''} ${q.question}`))
      }
      console.log(chalk.cyan(`\n  Responde/consume las preguntas y re-corre: harness start ${ticketId}\n`))
      process.exitCode = 2
      return
    }
  }

  // 7c-ter. Preflight read-only del entorno declarado (servicios/credenciales/
  // permisos). No expone valores; si falta algo requerido, no se implementa.
  {
    const discoveryForEnv = discoverySummary ?? await readDiscoverySummary(ticketId, cwd).catch(() => null)
    const rawIntrospection = harness?.qa?.introspection ?? null
    const introspection = rawIntrospection?.enabled === false ? null : rawIntrospection
    const env = discoveryForEnv?.environment
    const needsEnv = env && typeof env === 'object' && env.not_applicable !== true
    // Catálogo MCP automático: si hay servers configurados y no se desactivó
    // (qa.introspection.enabled=false), se lista la metadata de tools en cada
    // start. Si un server no está disponible, se omite sin bloquear.
    const catalog = Object.keys(harness?.mcp?.servers ?? {}).length > 0 &&
      introspection?.enabled !== false
    if (needsEnv || introspection || catalog) {
      const { runEnvironmentPreflight } = await import('../qa/environmentPreflight.js')
      const preflight = await runEnvironmentPreflight({
        discovery: discoveryForEnv ?? { environment: { not_applicable: true } },
        cwd,
        env: process.env,
        shell: harness?.qa?.shell ?? 'auto',
        introspection,
        catalog,
        catalogTimeoutMs: introspection?.timeout_ms ?? null,
        maxTools: introspection?.max_tools ?? 100,
        maxSchemaChars: introspection?.max_schema_chars ?? 1500,
      })
      await updateTicketState(ticketId, {
        environment_preflight: {
          status: preflight.ok ? 'ok' : 'blocked',
          checked_at: new Date().toISOString(),
          results: preflight.results,
          missing: preflight.missing,
          unverified: preflight.unverified ?? [],
          mcp_catalog: preflight.mcp_catalog ?? [],
        },
      }, cwd).catch(() => {})
      if (!preflight.ok) {
        console.log(chalk.yellow(`\n  ⏸ Preflight de entorno bloqueado; faltan o fallan: ${preflight.missing.join(', ')}`))
        for (const item of preflight.results.filter(r => r.ok === false)) {
          console.log(chalk.yellow(
            `    - [${item.kind}] ${item.name}: ${item.status}` +
            (item.how_provided ? ` (how_provided: ${item.how_provided})` : '')
          ))
        }
        console.log(chalk.cyan(`\n  Corrige la fuente declarada o agregá un probe verificable y re-corre: harness start ${ticketId}\n`))
        process.exitCode = 2
        return
      }
      if ((preflight.unverified ?? []).length > 0) {
        console.log(chalk.yellow(
          `\n  ⚠ Preflight: ${preflight.unverified.length} credencial(es) declarada(s) sin verificación automática ` +
          `(no bloquea): ${preflight.unverified.join(', ')}`
        ))
        for (const item of preflight.results.filter(r => r.status === 'unverified')) {
          console.log(chalk.yellow(
            `    - [${item.kind}] ${item.name}: unverified` +
            (item.how_provided ? ` (how_provided: ${item.how_provided})` : '') +
            ' — declarar `probe` si se requiere validar desde el CLI'
          ))
        }
      }
      console.log(chalk.gray('  [entorno] Preflight read-only OK'))
    }
  }

  // ── 7d. Tickets propuestos por discovery: el humano decide create/ready
  const discoveryForTickets = await readDiscoverySummary(ticketId, cwd)
  if (discoveryForTickets?.tickets_to_create?.length) {
    const proposals = discoveryForTickets.tickets_to_create
    const pendingProposals = proposals.filter(needsTicketDecision)
    if (pendingProposals.length > 0) {
      console.log(chalk.yellow(`\n→ ${pendingProposals.length} ticket(s) propuesto(s) pendientes de decisión:\n`))
      pendingProposals.forEach((item, index) => {
        console.log(chalk.yellow(`  ${index + 1}. ${item.summary ?? '(sin summary)'} — tipo: ${item.type ?? 'Sub-task'}`))
      })
      console.log(chalk.cyan('\n  El leader debe abrir `question` por cada propuesta: ¿crear? y ¿hacerlo harness:ready?'))
      console.log(chalk.cyan(`  Guarda las respuestas en progress/${ticketId}/discovery.json`))
      console.log(chalk.gray('  Campos: `create: true|false` y `harness_ready: true|false`.'))
      console.log(chalk.gray('  Después re-corre: harness start ' + ticketId + '\n'))
      printPendingCheckpoint({
        ticketId,
        reason: 'ticket_proposals_pending',
        decision: 'ticketsToCreate',
        artifact: `progress/${ticketId}/discovery.json`,
      })
      process.exitCode = 2
      return
    }

    const approved = proposals.filter(item => item.create === true)
    if (approved.length > 0) {
      let existingKids
      try {
        existingKids = await getChildren(ticketId)
      } catch (err) {
        console.log(chalk.red(`\n✗ No se pudo verificar tickets existentes: ${err.message}`))
        console.log(chalk.yellow('  No se creó nada para evitar duplicados. Re-corre: harness start ' + ticketId + '\n'))
        process.exitCode = 1
        return
      }
      const pendingDefs = filterNewTickets(approved, existingKids.map(k => k.fields?.summary))
      const skipped = proposals.length - pendingDefs.length
      if (skipped > 0) console.log(chalk.gray(`  ○ ${skipped} ticket(s) omitidos (no aprobados o ya existentes)`))
      console.log(chalk.cyan(`\n→ Creando ${pendingDefs.length} ticket(s) aprobados:\n`))
      for (const ticketDef of pendingDefs) {
        try {
          const projectKey = ticketId.split('-')[0]
          const { parentKey, labels: proposedLabels, parentOverridden } = sanitizeTicketDef(ticketDef, ticketId)
          if (parentOverridden) {
            console.log(chalk.yellow(`  ⚠ parent "${ticketDef.parent}" ignorado — se usa ${ticketId}`))
          }
          const labels = [...new Set(proposedLabels.filter(label => label !== 'harness:ready'))]
          if (ticketDef.harness_ready === true) labels.push('harness:ready')
          const issue = await createIssue({
            project:   { key: projectKey },
            issuetype: { name: resolveIssueType(
              ticketDef.type ?? 'Sub-task',
              harness.project?.tracker?.issue_types ?? {}
            ) },
            summary:   ticketDef.summary,
            ...(ticketDef.description ? { description: {
              type: 'doc', version: 1,
              content: [{ type: 'paragraph', content: [{ type: 'text', text: ticketDef.description }] }]
            }} : {}),
            labels,
            parent: { key: parentKey },
          })
          await upsertFeature({
            id:             issue.key,
            name:           ticketDef.summary,
            jira_id:        issue.key,
            jira_status:    'To Do',
            ticket_type:    ticketDef.type ?? 'Sub-task',
            harness_labels: labels,
            status:         'pending',
            discovery_done: false,
            blocked_reason: null,
            jira_bug_id:    null,
            test_cases:     [],
          }, cwd)
          console.log(chalk.green(`  ✓ ${issue.key} creado: ${ticketDef.summary}${labels.includes('harness:ready') ? ' [harness:ready]' : ''}`))
        } catch (err) {
          console.log(chalk.yellow(`  ⚠ No se pudo crear ticket "${ticketDef.summary}": ${err.message}`))
        }
      }
    } else {
      console.log(chalk.gray('  ○ Tickets propuestos: ninguno aprobado para crear'))
    }
  }

  // ── 8. Check architectural impact
  const archResult = await handleArchitecturalImpact(ticketId, harness, cwd, options)
  if (archResult?.pendingWorkItem || archResult?.invalidWorkItem ||
      archResult?.archCommitError || archResult?.workItemError) {
    console.log(chalk.yellow(
      '\n  ⏸ Arquitectura pendiente o inválida: no se generan specs hasta resolverla.\n'
    ))
    process.exitCode = process.exitCode || 2
    return
  }

  // ── 9. Move to In Review in Jira
  await jiraTransition(ticketId, 'in_review', 'Discovery complete, awaiting spec review', cwd)

  // ── 10. Mark discovery done, update feature state
  await markDiscoveryDone(ticketId, cwd)
  const currentFeature = await getByJiraId(ticketId, cwd)
  if (currentFeature?.status === 'pending' || currentFeature?.status === 'discovering') {
    await transition(ticketId, 'spec_ready', cwd)
  }
  await setTicketStatus(ticketId, 'spec_ready', cwd).catch(() => {})
  // No degradar un Gate 1 ya aprobado por un rerun de discovery/arch: si el
  // input hash no cambió, la aprobación sigue vigente (FLOW-02/ORQ-03).
  const docsState = await readTicketState(ticketId, cwd).catch(() => null)
  if (docsState?.gates?.docs?.status !== 'approved') {
    await setGate(ticketId, 'docs', { status: 'ready', specs_dir: `progress/${ticketId}/specs` }, cwd).catch(() => {})
  }

  // Generación determinística de specs (1.6.0): el CLI escribe los 3 archivos
  // desde ticket + discovery, sin inventar. El agente spec_author queda como
  // refinamiento opcional; el flujo sigue directo a approve docs.
  const { generateSpecs, SPEC_GENERATOR_VERSION } = await import('../specs/generator.js')
  const { reconcileContracts, contractReconciliationHandoff } = await import('../specs/contracts.js')
  const { readFile, ensureDir } = fsExtra
  const discMd  = await readFile(join(cwd, 'progress', ticketId, 'discovery.md'), 'utf8').catch(() => '')
  const discRaw = await readFile(join(cwd, 'progress', ticketId, 'discovery.json'), 'utf8').catch(() => '{}')
  let discJson = {}
  try { discJson = JSON.parse(discRaw) } catch { discJson = {} }
  // Fuente EARS: descripción del ticket en Jira (ADF→texto); fallback al
  // discovery md si el fetch falla. El JSON de discovery no trae descripción.
  const ticketFull = await getTicket(ticketId).catch(() => null)
  const ticketText = extractTextFromAdf(ticketFull?.fields?.description) || discMd
  const architectureText = await readFile(join(cwd, 'docs', 'architecture.md'), 'utf8').catch(() => '')
  const archDiffText = await readFile(join(cwd, 'progress', ticketId, 'arch_diff.md'), 'utf8').catch(() => '')
  // Contratos: discovery + resoluciones arquitectónicas estructuradas. Un
  // contrato pendiente no se congela en specs: se pide reconciliarlo antes.
  const contractState = reconcileContracts(discJson, archDiffText)
  if (contractState.errors.length > 0) {
    console.log(chalk.red('\n✗ Contratos de discovery inválidos:'))
    for (const error of contractState.errors) console.log(chalk.red(`  - ${error}`))
    console.log(chalk.yellow('\n  Corrige progress/' + ticketId + '/arch_diff.md (harness:arch-resolutions) o discovery.json y re-corre.\n'))
    process.exitCode = 1
    return
  }
  if (contractState.pending.length > 0) {
    const handoff = contractReconciliationHandoff({
      ticketId,
      pending: contractState.pending,
      archImpact: archResult?.hasImpact === true,
    })
    console.log(chalk.yellow(`\n  ⏸ ${contractState.pending.length} contrato(s) pendientes de decisión/reconciliación:`))
    for (const item of contractState.pending) {
      console.log(chalk.yellow(
        `    - ${item.id}${item.name ? `: ${item.name}` : ''} ` +
        `(owner: ${item.pending_owner || handoff.owner})`
      ))
    }
    console.log(chalk.cyan(`\n  ${handoff.instructions}\n`))
    await writeCurrent(
      SESSION_BEHAVIOR +
      `# Current Task: Contracts Reconciliation\n\n` +
      `**Ticket:** ${ticketId}\n\n` +
      `${handoff.instructions}\n`,
      cwd
    ).catch(() => {})
    await appendGraphifyContextToCurrent(ticketId, cwd).catch(() => false)
    printPendingCheckpoint({
      ticketId,
      reason: 'contracts_pending',
      decision: 'contractsReconciliation',
      artifact: handoff.artifact,
    })
    process.exitCode = 2
    return
  }
  // Verificación de fuente de decisiones: lee solo docs/ relativos y seguros.
  // Un archivo ausente se marca como null para que el resolver lo reporte.
  const sourceTexts = {}
  const decisionSources = [...new Set((Array.isArray(discJson?.decisions) ? discJson.decisions : [])
    .map(decision => String(decision?.source ?? '').split('#')[0].trim())
    .filter(rel => /^docs\/[^/].*\.md$/i.test(rel) && !rel.includes('..')))]
  for (const rel of decisionSources) {
    sourceTexts[rel] = await readFile(join(cwd, rel), 'utf8').catch(() => null)
  }
  const specs = generateSpecs({
    ticketId,
    summary:          ticketFull?.fields?.summary ?? currentFeature?.name ?? ticketId,
    descriptionText:  ticketText,
    discoveryMd:      discMd,
    discoveryJson:    discJson,
    archSignalsApplied: archResult?.applied === true,
    architectureText,
    archDiffText,
    sourceTexts,
    cwd,
  })
  const specsDir = join(cwd, 'progress', ticketId, 'specs')
  await ensureDir(specsDir)
  const hashInput = (value) => createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex')
  const inputHashes = {
    requirements: hashInput(ticketText + '\u0000' + discMd + '\u0000' + JSON.stringify(discJson) + '\u0000' + `gen:${SPEC_GENERATOR_VERSION}`),
    design: hashInput(discMd + '\u0000' + JSON.stringify(discJson) + '\u0000' + architectureText + '\u0000' + archDiffText + '\u0000' + `gen:${SPEC_GENERATOR_VERSION}`),
    tasks: hashInput(discMd + '\u0000' + JSON.stringify(discJson) + '\u0000' + (specs.requirements ?? '') + '\u0000' + `gen:${SPEC_GENERATOR_VERSION}`),
  }
  const previousState = await readTicketState(ticketId, cwd).catch(() => null)
  const previousHashes = previousState?.specs?.hashes ?? {}
  const hasPreviousHashes = Object.keys(previousHashes).length > 0
  const changedSpecs = hasPreviousHashes
    ? new Set(SPEC_FILES.filter(name => previousHashes[name] !== inputHashes[name]))
    : new Set()
  // Si hay estado previo de inputs, pasar output_hashes (o {} si es legacy)
  // para no pisar archivos refinados por spec_author/humano.
  const prevOutputHashes = hasPreviousHashes
    ? (previousState?.specs?.output_hashes ?? {})
    : null
  const writeResult = await writeSpecsSafely(specsDir, specs, {
    force: options.forceSpecs === true,
    only: changedSpecs,
    outputHashes: prevOutputHashes,
  })
  const nextOutputHashes = { ...(prevOutputHashes ?? {}) }
  for (const name of SPEC_FILES) {
    const target = join(specsDir, `${name}.md`)
    if (writeResult.written.includes(target)) nextOutputHashes[name] = contentHash(specs[name] ?? '')
  }
  for (const name of SPEC_FILES) {
    if (writeResult.refined.some(item => item.name === name)) delete nextOutputHashes[name]
  }

  // Validar el contenido EFECTIVO en disco: un generado con open questions que
  // no se escribió (porque se preservó el canónico) no debe generar ruido.
  {
    const { validateSpecs } = await import('../qa/artifactValidator.js')
    const effective = {}
    for (const name of SPEC_FILES) {
      const target = join(specsDir, `${name}.md`)
      effective[name] = writeResult.written.includes(target)
        ? specs[name]
        : await readFile(target, 'utf8').catch(() => specs[name] ?? '')
    }
    const specErrors = validateSpecs({ ...effective, cwd })
    if (specErrors.length > 0) {
      console.log(chalk.yellow('\n  ⚠ Specs efectivos con defectos de formato:'))
      for (const error of specErrors.slice(0, 10)) console.log(chalk.yellow(`    - ${error}`))
    }
  }

  if (writeResult.refined.length > 0) {
    console.log(chalk.yellow(
      `  ⚠ ${writeResult.refined.length} spec(s) refinado(s) preservado(s) pese a cambio de inputs:`))
    for (const item of writeResult.refined) console.log(chalk.gray(`    ${item.existing} (refinado)`))
    console.log(chalk.gray('    Si querés regenerarlos desde discovery: harness start <ticket> --force-specs\n'))
  }
  if (writeResult.preserved.length > 0) {
    console.log(chalk.yellow(
      `  ○ ${writeResult.preserved.length} spec(s) existente(s) conservado(s); ` +
      `el canónico es la fuente de verdad`
    ))
    for (const item of writeResult.preserved) {
      console.log(chalk.gray(`    ${item.existing}`))
    }
    if (writeResult.removed.length > 0) {
      console.log(chalk.gray(
        `    ${writeResult.removed.length} copia(s) .generated.md obsoleta(s) eliminada(s)`
      ))
    }
  }
  console.log(chalk.green(
    `  ✓ Specs generados en progress/${ticketId}/specs/` +
    (writeResult.preserved.length > 0 ? ' (existentes preservados)' : '')
  ))
  // Guardar huella de inputs y del contenido generado: los reruns solo
  // regeneran lo que sigue siendo propiedad del CLI (no refinado).
  await updateTicketState(ticketId, {
    specs: {
      hashes: inputHashes,
      output_hashes: nextOutputHashes,
      stale: writeResult.refined.length > 0,
      reason: writeResult.refined.length > 0
        ? `inputs cambiaron pero se preservaron specs refinados: ${writeResult.refined.map(i => i.name).join(', ')}`
        : null,
    },
  }, cwd).catch(() => {})

  const questionsBlock = await openQuestionsHandoff(ticketId, cwd).catch(() => '## Open questions\n- Ninguna.')
  await writeCurrent(
    SESSION_BEHAVIOR +
    `# Current Task: Spec Review\n\n` +
    `**Ticket:** ${ticketId}\n\n` +
    `Los specs fueron generados por el CLI en \`progress/${ticketId}/specs/\`.\n\n` +
    `## Siguiente\n` +
    `1. Revisa \`progress/${ticketId}/specs/requirements.md\`, \`design.md\`, \`tasks.md\`\n` +
    `   (opcional: el agente spec_author puede pulirlos con .harness/agents/prompts/spec_author.md)\n` +
    `2. Run: \`harness approve docs\`\n\n` +
    questionsBlock + `\n`,
    cwd
  )
  await appendGraphifyContextToCurrent(ticketId, cwd).catch(() => false)

  // Verificación post-escritura: "complete" solo si los specs quedaron
  // verificados en disco, con rutas absolutas a la vista. Sin esto, un run
  // en directorio equivocado declaraba éxito sin dejar nada.
  const specFiles = ['requirements.md', 'design.md', 'tasks.md']
  const missingSpecs = []
  for (const f of specFiles) {
    const content = await readFile(join(specsDir, f), 'utf8').catch(() => '')
    if (!content.trim()) missingSpecs.push(join(specsDir, f))
  }
  if (missingSpecs.length > 0) {
    console.log(chalk.red(`\n✗ Specs no verificados en disco:\n${missingSpecs.map(p => `  - ${p}`).join('\n')}\n`))
    process.exit(1)
  }
  console.log(chalk.green(`  ✓ Specs verificados en disco:`))
  specFiles.forEach(f => console.log(chalk.gray(`    ${join(specsDir, f)}`)))

  console.log(chalk.green(`\n✓ Discovery complete for ${ticketId}\n`))
  console.log(chalk.cyan(`→ Specs listos en progress/${ticketId}/specs/ — revisa y corre: harness approve docs\n`))

  await appendHistory(`harness start completed for ${ticketId} (specs verificados)`, cwd)
}

// Sanea un ticket propuesto por el agente antes de crearlo en Jira: el padre
// siempre es el ticket en curso y solo valen labels del espacio harness.
// Exportada para tests.
export function sanitizeTicketDef(ticketDef, ticketId) {
  const parentOverridden = Boolean(ticketDef?.parent) && ticketDef.parent !== ticketId
  const labels = Array.isArray(ticketDef?.labels)
    ? ticketDef.labels.filter(l => typeof l === 'string' && l.startsWith('harness:'))
    : []
  return { parentKey: ticketId, labels, parentOverridden }
}

// Filtra defs ya existentes por summary (case-insensitive): re-correr start
// no debe duplicar tickets hijos ni tasks arquitecturales. Exportada para tests.
export function filterNewTickets(defs, existingSummaries) {
  const have = new Set((existingSummaries ?? []).map(s => (s ?? '').trim().toLowerCase()))
  return (defs ?? []).filter(d => !have.has((d.summary ?? '').trim().toLowerCase()))
}

// Una propuesta sin create/harness_ready no se crea: el leader debe preguntar.
export function needsTicketDecision(def) {
  if (!def) return false
  if (def.create === null || def.create === undefined) return true
  if (def.create === true && (def.harness_ready === null || def.harness_ready === undefined)) return true
  return false
}

// ─── Handle architectural impact ──────────────────────────────────────────────

function adfParagraph(text) {
  return {
    type: 'doc',
    version: 1,
    content: [{ type: 'paragraph', content: [{ type: 'text', text: String(text ?? '') }] }],
  }
}

function archChangeComment(ticketId, { commitSha = null, signals = [] } = {}) {
  return [
    `[harness] Cambio arquitectural aplicado por ${ticketId}.`,
    'Documento: docs/architecture.md',
    `Diff: progress/${ticketId}/arch_diff.md`,
    ...(commitSha ? [`Commit: ${commitSha}`] : []),
    ...(signals.length ? [`Señales: ${signals.join(', ')}`] : []),
  ].join('\n')
}

// Registra el cambio arquitectural una sola vez: comentario por defecto o
// work item opt-in aprobado por el humano. No crea nada si el work item está
// pendiente o inválido; el llamador decide el checkpoint.
async function recordArchChange(ticketId, harness, cwd, diffText, {
  commitSha = null,
  signals = [],
} = {}) {
  const item = parseArchWorkItem(diffText)
  if (item && archWorkItemDecisionPending(item)) return { pending: true, item }
  if (item) {
    const errors = validateArchWorkItem(item)
    if (errors.length > 0) return { invalid: errors, item }
  }

  const state = await readTicketState(ticketId, cwd).catch(() => null)
  const comment = archChangeComment(ticketId, { commitSha, signals })

  if (item?.create !== true) {
    if (state?.arch_comment_recorded) return { skipped: true, commented: true }
    await addComment(ticketId, comment).catch((err) => {
      console.log(chalk.yellow(`  ⚠ No se pudo comentar el cambio arquitectural: ${err.message}`))
    })
    await updateTicketState(ticketId, { arch_comment_recorded: true }, cwd).catch(() => {})
    return { commented: true }
  }

  if (state?.arch_work_item_id) {
    console.log(chalk.gray(`  ○ Work item arquitectural ${state.arch_work_item_id} ya registrado — omitiendo`))
    return { skipped: true, created: state.arch_work_item_id }
  }
  if (!harness.jira?.architecture_epic_id) {
    console.log(chalk.yellow(
      '\n⚠ El work item arquitectural está aprobado pero falta jira.architecture_epic_id.\n' +
      '  Se registra solo el comentario en el ticket padre.\n'
    ))
    if (!state?.arch_comment_recorded) {
      await addComment(ticketId, comment).catch(() => {})
      await updateTicketState(ticketId, { arch_comment_recorded: true }, cwd).catch(() => {})
    }
    return { commented: true, noEpic: true }
  }

  let epicKids
  try {
    epicKids = await getChildren(harness.jira.architecture_epic_id)
  } catch (err) {
    return { searchError: err.message }
  }
  const summary = String(item.summary ?? '').trim()
  const existing = epicKids.find(k =>
    String(k.fields?.summary ?? '').trim().toLowerCase() === summary.toLowerCase()
  )
  if (existing) {
    await updateTicketState(ticketId, { arch_work_item_id: existing.key }, cwd).catch(() => {})
    console.log(chalk.gray(`  ○ Work item arquitectural ${existing.key} ya existe — omitiendo duplicado`))
    return { skipped: true, created: existing.key }
  }

  const projectKey = ticketId.split('-')[0]
  const issue = await createIssue({
    project: { key: projectKey },
    issuetype: {
      name: resolveIssueType(
        item.type ?? 'Task',
        harness.project?.tracker?.issue_types ?? {}
      ),
    },
    summary,
    description: adfParagraph(archWorkItemDescription(item)),
    labels: archWorkItemLabels(item),
    parent: { key: harness.jira.architecture_epic_id },
  })
  for (const linked of [item.related_ticket, item.parent_feature]) {
    if (!String(linked ?? '').trim()) continue
    await addIssueLink(issue.key, String(linked).trim(), 'relates to').catch((err) => {
      console.log(chalk.yellow(`  ⚠ Work item ${issue.key}: no se pudo vincular ${linked}: ${err.message}`))
    })
  }
  await updateTicketState(ticketId, { arch_work_item_id: issue.key }, cwd).catch(() => {})
  await addComment(ticketId, `${comment}\nWork item: ${issue.key}`).catch(() => {})
  console.log(chalk.green(`  ✓ Work item arquitectural ${issue.key} creado y vinculado`))
  return { created: issue.key }
}

async function commitOrReuseArchitectureChange(ticketId, signals, cwd) {
  const state = await readTicketState(ticketId, cwd).catch(() => null)
  if (state?.arch_change_applied) {
    return { commitSha: state.arch_commit_sha ?? null, applied: false }
  }

  const git = simpleGit(cwd)
  const dirty = await git.raw(['status', '--porcelain', '--', 'docs/architecture.md']).catch(() => '')
  if (!String(dirty).trim()) {
    throw new Error(
      'docs/architecture.md no cambió. El arquitecto debe editarlo directamente en la branch del ticket antes de aprobar.'
    )
  }

  const { filesWithConflictMarkers } = await import('../git/branches.js')
  const marked = await filesWithConflictMarkers(cwd, ['docs/architecture.md', `progress/${ticketId}/arch_diff.md`])
    .catch(() => [])
  if (marked.length > 0) {
    throw new Error(`No se commitea con marcadores de conflicto en ${marked.join(', ')}`)
  }

  await git.add('docs/architecture.md')
  await git.commit(`arch(${ticketId}): apply architectural change — ${signals.join(', ')}`)
  const commitSha = (await git.revparse(['HEAD'])).trim()
  await updateTicketState(ticketId, { arch_change_applied: true, arch_commit_sha: commitSha }, cwd).catch(() => {})
  return { commitSha, applied: true }
}

async function handleArchitecturalImpact(ticketId, harness, cwd, options = {}) {
  const { hasImpact, signals, advisorySignals } = await detectArchitecturalImpact(ticketId, cwd)
  if (!hasImpact) {
    if (Array.isArray(advisorySignals) && advisorySignals.length > 0) {
      console.log(chalk.gray(`  ○ Señal arquitectónica heurística ignorada (advisory): ${advisorySignals.join(', ')}`))
      console.log(chalk.gray('    discovery.json no declaró arch_impact; el arquitecto no se invoca por prosa.'))
    }
    return { applied: false, hasImpact: false }
  }

  // pathExists ya importado en top-level
  const diffPath = join(cwd, 'progress', ticketId, 'arch_diff.md')

  console.log(chalk.yellow('\n⚠  Cambio arquitectural detectado'))
  console.log(chalk.gray(`   Ticket: ${ticketId}`))
  console.log(chalk.gray(`   Señales: ${signals.join(', ')}`))

  // Request diff from architect if not already present — y esperar el diff
  // en el mismo run en vez de soltar (igual que el resto de fases)
  if (!await pathExists(diffPath)) {
    await requestArchitectDiff(ticketId, signals, cwd)
    await appendGraphifyContextToCurrent(ticketId, cwd).catch(() => false)
    if (options.wait === false) {
      console.log(chalk.cyan(`\n→ Instrucciones de arquitectura escritas en progress/current.md`))
      console.log(chalk.cyan(`  Ejecuta el agente arquitecto, luego corre: harness start ${ticketId}\n`))
      process.exit(0)
    }
    const { waitForAgentFilesLoop, timeoutMin } = await import('../gates/agentWait.js')
    if (!await waitForAgentFilesLoop([`progress/${ticketId}/arch_diff.md`], cwd, timeoutMin(options) * 60 * 1000, 'arquitecto')) {
      console.log(chalk.cyan(`  Ejecuta el agente arquitecto, luego corre: harness start ${ticketId}\n`))
      process.exit(0)
    }
  }

  console.log(chalk.cyan(`\n   Racional arquitectural: progress/${ticketId}/arch_diff.md`))

  // El arquitecto edita docs/architecture.md directamente. arch_diff.md es
  // racional + work item, no un parche que el CLI aplique.
  const { readFile } = fsExtra
  const diffText = await readFile(diffPath, 'utf8').catch(() => '')
  // El arquitecto puede cerrar un falso positivo sin tocar arquitectura: deja
  // constancia con `harness:arch-no-op` y el CLI acepta el cierre sin commit (B-14).
  if (/<!--\s*harness:arch-no-op\s*-->/i.test(diffText)) {
    const archStateNoop = await readTicketState(ticketId, cwd).catch(() => null)
    if (!archStateNoop?.arch_noop) {
      await updateTicketState(ticketId, {
        arch_noop: true,
        arch_noop_at: new Date().toISOString(),
      }, cwd).catch(() => {})
      await appendHistory(`Architecture no-op recorded for ${ticketId} (false positive signal)`, cwd).catch(() => {})
    }
    console.log(chalk.green('  ✓ Arquitecto cerró sin cambio arquitectónico (harness:arch-no-op)'))
    return { applied: false, hasImpact: false, noOp: true }
  }
  let archWorkItem = null
  try {
    archWorkItem = parseArchWorkItem(diffText)
  } catch (err) {
    console.log(chalk.red(`\n✗ ${err.message}\n`))
    process.exitCode = 1
    return { applied: false, hasImpact: true, invalidWorkItem: true }
  }
  if (archWorkItem && archWorkItemDecisionPending(archWorkItem)) {
    console.log(chalk.yellow('\n→ Work item arquitectural pendiente de decisión:\n'))
    console.log(chalk.yellow(`  ${archWorkItem.summary ?? '(sin summary)'} — tipo: ${archWorkItem.type ?? 'Task'}`))
    console.log(chalk.cyan('\n  El leader debe abrir `question`: ¿crear el work item? y ¿hacerlo harness:ready?'))
    console.log(chalk.cyan(`  Guarda las respuestas en progress/${ticketId}/arch_diff.md`))
    console.log(chalk.gray('  Campos del bloque `harness:arch-work-item`: `create` y `harness_ready`.'))
    console.log(chalk.gray(`  Después re-corre: harness start ${ticketId}\n`))
    printPendingCheckpoint({
      ticketId,
      reason: 'arch_work_item_pending',
      decision: 'archWorkItem',
      artifact: `progress/${ticketId}/arch_diff.md`,
    })
    process.exitCode = 2
    return { applied: false, hasImpact: true, pendingWorkItem: true }
  }
  if (archWorkItem) {
    const errors = validateArchWorkItem(archWorkItem)
    if (errors.length > 0) {
      console.log(chalk.red('\n✗ Work item arquitectural incompleto:'))
      for (const error of errors) console.log(chalk.red(`  - ${error}`))
      console.log(chalk.gray(`  Corrige el bloque en progress/${ticketId}/arch_diff.md y re-corre.\n`))
      process.exitCode = 1
      return { applied: false, hasImpact: true, invalidWorkItem: true }
    }
  }
  const archState = await readTicketState(ticketId, cwd).catch(() => null)
  if (archState?.arch_change_recorded || archState?.arch_comment_recorded || archState?.arch_work_item_id) {
    console.log(chalk.gray('  ○ El cambio arquitectural ya fue registrado para este ticket — sin repetir'))
    return { applied: true, hasImpact: true, alreadyApplied: true }
  }

  if (!readDecision('arch', options).found && isNoWait(options)) {
    console.log(chalk.cyan(`  Decisión pendiente. Re-corre: harness start ${ticketId} --arch <A|R|X>\n`))
    process.exit(0)
  }
  const choice = await askChoice('arch', {
    message: '¿Cómo deseas proceder?',
    choices: [
      { name: '[A] Aprobar', value: 'A' },
      { name: '[R] Revisar con el Arquitecto', value: 'R' },
      { name: '[X] Rechazar', value: 'X' },
    ],
    options,
    flag: '--arch <A|R|X>',
    checkpoint: {
      artifact: `progress/${ticketId}/arch_diff.md`,
      summary: `Cambio arquitectural detectado: ${signals.join(', ')}.`,
    },
  })

  if (choice === 'A') {
    let commitSha = null
    try {
      const committed = await commitOrReuseArchitectureChange(ticketId, signals, cwd)
      commitSha = committed.commitSha
      if (committed.applied) console.log(chalk.gray(`  [git] Commit creado: arch(${ticketId})`))
    } catch (err) {
      console.log(chalk.red(`\n✗ ${err.message}\n`))
      process.exitCode = 1
      return { applied: false, hasImpact: true, archCommitError: true }
    }
    try {
      const rec = await recordArchChange(ticketId, harness, cwd, diffText, { commitSha, signals })
      if (rec.pending) {
        console.log(chalk.yellow('\n→ Work item arquitectural pendiente de decisión. Re-corre: harness start ' + ticketId + '\n'))
        printPendingCheckpoint({
          ticketId,
          reason: 'arch_work_item_pending',
          decision: 'archWorkItem',
          artifact: `progress/${ticketId}/arch_diff.md`,
        })
        process.exitCode = 2
        return { applied: true, hasImpact: true, pendingWorkItem: true }
      }
      if (rec.invalid) {
        console.log(chalk.red('\n✗ Work item arquitectural incompleto:'))
        for (const error of rec.invalid) console.log(chalk.red(`  - ${error}`))
        process.exitCode = 1
        return { applied: true, hasImpact: true, workItemError: true }
      }
      if (rec.searchError) {
        console.log(chalk.red(`\n✗ No se pudo verificar el work item arquitectural: ${rec.searchError}`))
        console.log(chalk.yellow('  No se creó nada para evitar duplicados. Re-corre: harness start ' + ticketId + '\n'))
        process.exitCode = 1
        return { applied: true, hasImpact: true, workItemError: true }
      }
      await updateTicketState(ticketId, { arch_change_recorded: true }, cwd).catch(() => {})
    } catch (err) {
      console.log(chalk.red(`\n✗ No se pudo registrar el cambio arquitectural: ${err.message}\n`))
      process.exitCode = 1
      return { applied: true, hasImpact: true, workItemError: true }
    }
    console.log(chalk.green('  ✓ Cambio arquitectural aprobado y commiteado\n'))
    return { applied: true, hasImpact: true }

  } else if (choice === 'R') {
    console.log(chalk.cyan('\n→ Iniciando sesión de revisión con el Arquitecto (Modo A)'))
    console.log(chalk.gray('  Habla con el Arquitecto en tu IDE para refinar el diff.'))
    console.log(chalk.gray('  Cuando estés conforme, actualiza el archivo y regresa.\n'))

    if (!readDecision('archFinal', options).found && isNoWait(options)) {
      console.log(chalk.cyan(`  Decisión final pendiente. Re-corre: harness start ${ticketId} --arch R --arch-final <A|X>\n`))
      process.exit(0)
    }
    const final = await askChoice('archFinal', {
      message: '¿Decisión final sobre el diff revisado?',
      choices: [
        { name: '[A] Aprobar este diff', value: 'A' },
        { name: '[X] Rechazar', value: 'X' },
      ],
      options,
      flag: '--arch-final <A|X>',
      checkpoint: {
        artifact: `progress/${ticketId}/arch_diff.md`,
        summary: 'Diff arquitectural revisado; falta la decisión final.',
      },
    })

    if (final === 'A') {
      let commitSha = null
      try {
        const committed = await commitOrReuseArchitectureChange(ticketId, signals, cwd)
        commitSha = committed.commitSha
        if (committed.applied) console.log(chalk.gray(`  [git] Commit creado: arch(${ticketId})`))
      } catch (err) {
        console.log(chalk.red(`\n✗ ${err.message}\n`))
        process.exitCode = 1
        return { applied: false, hasImpact: true, archCommitError: true }
      }
      try {
        const rec = await recordArchChange(ticketId, harness, cwd, diffText, { commitSha, signals })
        if (rec.pending) {
          console.log(chalk.yellow('\n→ Work item arquitectural pendiente de decisión. Re-corre: harness start ' + ticketId + '\n'))
          printPendingCheckpoint({
            ticketId,
            reason: 'arch_work_item_pending',
            decision: 'archWorkItem',
            artifact: `progress/${ticketId}/arch_diff.md`,
          })
          process.exitCode = 2
          return { applied: true, hasImpact: true, pendingWorkItem: true }
        }
        if (rec.invalid) {
          console.log(chalk.red('\n✗ Work item arquitectural incompleto:'))
          for (const error of rec.invalid) console.log(chalk.red(`  - ${error}`))
          process.exitCode = 1
          return { applied: true, hasImpact: true, workItemError: true }
        }
        if (rec.searchError) {
          console.log(chalk.red(`\n✗ No se pudo verificar el work item arquitectural: ${rec.searchError}`))
          console.log(chalk.yellow('  No se creó nada para evitar duplicados. Re-corre: harness start ' + ticketId + '\n'))
          process.exitCode = 1
          return { applied: true, hasImpact: true, workItemError: true }
        }
        await updateTicketState(ticketId, { arch_change_recorded: true }, cwd).catch(() => {})
      } catch (err) {
        console.log(chalk.red(`\n✗ No se pudo registrar el cambio arquitectural: ${err.message}\n`))
        process.exitCode = 1
        return { applied: true, hasImpact: true, workItemError: true }
      }
      console.log(chalk.green('  ✓ Cambio arquitectural aprobado y commiteado\n'))
      return { applied: true, hasImpact: true }
    } else {
      await rejectArchChange(ticketId, cwd)
    }

  } else {
    await rejectArchChange(ticketId, cwd)
  }
}

async function rejectArchChange(ticketId, cwd) {
  const { blockFeature } = await import('../state/featureList.js')
  await blockFeature(ticketId, 'Architectural change rejected by user', null, cwd)
  console.log(chalk.red('\n  Cambio arquitectural rechazado.'))
  console.log(chalk.yellow(`  El ticket ${ticketId} no puede proceder con el enfoque actual.`))
  console.log(chalk.yellow('  Actualiza el ticket en Jira y ejecuta: ' + chalk.cyan(`harness scan ${ticketId}`) + '\n'))
  process.exit(0)
}

// ─── Build context tree ───────────────────────────────────────────────────────

function buildContextTree(ticket, children) {
  const lines = [
    `# Context Tree: ${ticket.key}`,
    '',
    `**${ticket.key}** [${ticket.fields.issuetype.name}] ${ticket.fields.summary} → ${ticket.fields.status.name}`,
  ]

  const desc = extractTextFromAdf(ticket.fields.description)
  if (desc) lines.push('', '## Ticket Description', '', desc)

  for (const child of children) {
    lines.push(`  ├── **${child.key}** [${child.fields.issuetype.name}] ${child.fields.summary} → ${child.fields.status.name}`)
  }

  lines.push('', `_Built: ${new Date().toISOString()}_`)
  return lines.join('\n')
}

// ─── Coordination mode ────────────────────────────────────────────────────────

async function handleCoordinationMode(ticket, children, cwd, options = {}) {
  const DONE_STATUSES = ['Done', 'Closed', 'Resolved']
  const pending = children.filter(c => !DONE_STATUSES.includes(c.fields.status.name))

  if (pending.length === 0) {
    console.log(chalk.green('  All children are done. This ticket is ready to close.\n'))
    return
  }

  // ── R8.11: detectar dependencias blocks/is blocked by ──────────────────────
  const { getLinkedIssues } = await import('../jira/client.js')

  // Para cada hijo pendiente, verificar si tiene dependencias bloqueantes no resueltas
  const pendingWithDeps = await Promise.all(pending.map(async (child) => {
    const links = await getLinkedIssues(child.key).catch(() => [])
    const blockers = links.filter(l => {
      const typeName = l.type?.name?.toLowerCase() ?? ''
      const isBlockedBy = typeName.includes('is blocked') || typeName === 'blocks'
      const isInward = !!l.inwardIssue
      // "is blocked by" inward link significa que este ticket es el bloqueado
      return isBlockedBy && isInward
    })
    const unresolvedBlockers = blockers.filter(l => {
      const status = l.inwardIssue?.fields?.status?.name ?? ''
      return !DONE_STATUSES.includes(status)
    })
    return { child, unresolvedBlockers }
  }))

  // Separar tickets bloqueados de los libres
  const free    = pendingWithDeps.filter(({ unresolvedBlockers }) => unresolvedBlockers.length === 0)
  const blocked = pendingWithDeps.filter(({ unresolvedBlockers }) => unresolvedBlockers.length > 0)

  // Resumen compacto: el detalle de cada hijo vive en context.md y en el menú.
  console.log(chalk.cyan('\n── Hijos pendientes ─────────────────────────────────\n'))
  console.log(`  Pendientes: ${pending.length} (${free.length} libres · ${blocked.length} bloqueados)`)
  if (free[0]) console.log(`  Recomendado: ${free[0].child.key} — ${free[0].child.fields.summary}`)
  if (blocked.length > 0) {
    console.log(`  Bloqueados: ${blocked.map(({ child }) => child.key).join(', ')}`)
  }
  console.log('  Detalle y opciones en el menú; no se imprime el árbol completo.\n')

  // Determinar el siguiente ticket recomendado (primer hijo libre)
  const recommended = free[0]?.child

  if (!recommended) {
    console.log(chalk.yellow('  Todos los hijos pendientes tienen dependencias bloqueantes sin resolver.'))
    console.log(chalk.gray('  Resuelve las dependencias en Jira antes de continuar.\n'))
    return
  }

  // Verificar si el recomendado tiene dependencias (aunque es libre, mostrar advertencia si las tiene)
  // En este punto, recommended ya es "libre" (sin unresolvedBlockers) así que podemos proceder

  // Si hay tickets bloqueados además del recomendado, informar
  if (blocked.length > 0) {
    console.log(chalk.yellow(`  ⚠ ${blocked.length} hijo(s) tienen dependencias sin resolver — sugerido omitirlos por ahora.`))
    console.log()
  }

  const choices = [
    { name: `[R] Trabajar en el recomendado: ${recommended.key} — ${recommended.fields.summary}`, value: 'R' },
    ...free.slice(1).map((item, i) => ({
      name: `[${i + 2}] ${item.child.key} — ${item.child.fields.summary}`,
      value: item.child.key,
    })),
  ]

  // Si hay tickets bloqueados, ofrecer opciones R8.11
  if (blocked.length > 0) {
    choices.push(...blocked.map(({ child, unresolvedBlockers }) => ({
      name: `[⊘] ${child.key} — ${child.fields.summary} (bloqueado por ${unresolvedBlockers.map(b => b.inwardIssue.key).join(', ')})`,
      value: child.key,
    })))
  }

  const childDecision = readDecision('child', options)
  let selected
  if (childDecision.found) {
    const requested = String(childDecision.value).trim()
    selected = requested.toUpperCase() === 'R' ? 'R' : requested.toUpperCase()
    const knownKeys = new Set([...free, ...blocked].map(({ child }) => child.key))
    if (selected !== 'R' && !knownKeys.has(selected)) {
      console.log(chalk.red(`\n✗ Hijo desconocido: ${requested}. Válidos: ${[...knownKeys].join(', ')}\n`))
      process.exit(1)
    }
  } else if (isNoWait(options)) {
    console.log(chalk.cyan(`\n→ Selecciona el hijo a trabajar: harness start ${ticket.key} --child <KEY>\n`))
    process.exit(0)
  } else if (isNonInteractive(options)) {
    throw new MissingDecisionError('--child <KEY>', 'Selecciona el hijo de la épica')
  } else {
    selected = await askChoice('child', {
      message: '¿En qué ticket quieres trabajar?',
      choices,
      options,
      flag: '--child <KEY>',
      checkpoint: {
        artifact: `progress/${ticket.key}/context.md`,
        summary: `${pending.length} hijo(s) pendiente(s); recomendado: ${recommended.key}.`,
      },
    })
  }

  // 'R' es el recomendado — resolver a su key real (antes imprimía "start R")
  let targetKey = selected === 'R' ? recommended.key : selected

  const selectedIsBlocked = blocked.find(({ child }) => child.key === targetKey)

  if (selectedIsBlocked) {
    // R8.11: el usuario eligió un ticket con dependencias bloqueantes
    const blockerList = selectedIsBlocked.unresolvedBlockers
      .map(b => `${b.inwardIssue.key} (${b.inwardIssue.fields?.status?.name ?? 'Unknown'})`)
      .join(', ')

    console.log(chalk.yellow(`\n  ⚠ ${targetKey} depende de: ${blockerList}`))

    const blockedDecision = readDecision('blockedAction', options)
    let action
    if (blockedDecision.found) {
      action = String(blockedDecision.value).trim().toUpperCase()
      if (!['E', 'S', 'I'].includes(action)) {
        console.log(chalk.red(`\n✗ --blocked-action inválido: ${blockedDecision.value}. Válidos: E, S, I\n`))
        process.exit(1)
      }
    } else if (isNoWait(options)) {
      console.log(chalk.cyan(`\n  ${targetKey} está bloqueado. Re-corre con --blocked-action <E|S|I>.\n`))
      process.exit(0)
    } else if (isNonInteractive(options)) {
      throw new MissingDecisionError('--blocked-action <E|S|I>', `${targetKey} está bloqueado`)
    } else {
      action = await askChoice('blockedAction', {
        message: '¿Cómo deseas proceder?',
        choices: [
          { name: '[E] Esperar — vuelve cuando se resuelvan las dependencias', value: 'E' },
          { name: '[S] Saltar — elige otro ticket sin dependencias bloqueantes', value: 'S' },
          { name: '[I] Ignorar — proceder de todos modos (bajo tu responsabilidad)', value: 'I' },
        ],
        options,
        flag: '--blocked-action <E|S|I>',
        checkpoint: {
          artifact: `progress/${ticket.key}/context.md`,
          summary: `${targetKey} bloqueado por: ${blockerList}.`,
        },
      })
    }

    if (action === 'E') {
      console.log(chalk.yellow(`\n  Esperando resolución de dependencias. Vuelve cuando ${blockerList} estén Done.\n`))
      return
    }
    if (action === 'S') {
      if (free.length === 0) {
        console.log(chalk.yellow('\n  No hay tickets sin dependencias bloqueantes disponibles.\n'))
        return
      }
      targetKey = free[0].child.key
      console.log(chalk.cyan(`\n→ Saltando a ${targetKey}\n`))
    } else {
      // action === 'I': ignorar y proceder
      console.log(chalk.yellow(`\n  ⚠ Procediendo con ${targetKey} ignorando dependencias bloqueantes.\n`))
    }
  }

  // Arrancar el hijo directamente: imprime el comando equivalente y continúa
  // el flujo completo (branch, discovery, specs) en vez de dejar al usuario en main
  console.log(chalk.cyan(`\n→ Iniciando ${targetKey} (equivale a: harness start ${targetKey})\n`))
  return startCommand(targetKey)
}


