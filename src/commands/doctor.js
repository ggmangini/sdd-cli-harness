import chalk from 'chalk'
import { getActive, getByJiraId, readList, writeList } from '../state/featureList.js'
import { ensureTicketState, readTicketState, ticketPhase } from '../state/ticketState.js'
import fsExtra from 'fs-extra'
import { join } from 'path'
import { scanProject, findHarnessStashes, repairFromStash, scanGitState, gitStateProblems, repairGitState } from '../git/doctor.js'
import { LOCAL_STATE_PATHS, checkoutTicketBranch, logCheckout } from '../git/branches.js'
import { resolveTicketContext, evaluateTicketContext } from '../state/ticketContext.js'
import { checkAgentPrompts } from '../scaffold/agentArtifacts.js'
import { checkContextDocs, mergeDocContracts } from '../scaffold/docContracts.js'
import { loadProjectBoundary, classifyProjectPaths } from '../project/scope.js'
import { ensureToolingManifest, readToolingManifest } from '../project/tooling.js'
import { toolingNeedsRefresh, ensureToolingAfterCheckout } from '../scaffold/toolingLifecycle.js'
import { evaluateCapabilities, printCapabilities, requiredCapabilityProblems } from '../setup/capabilities.js'
import { ROLE_CAPABILITIES, effectiveCapabilities } from '../agents/capabilities.js'
import { resolveContextBudget } from '../graphify/budget.js'
import { readDefects, openDefects, formatDefect } from '../state/defects.js'
import { jsonEnvelope, jsonError, EXIT_CODES } from '../cli/json.js'
import { buildDoctorJson } from './doctorJson.js'

// Puro: entradas en in_progress simultáneo (lo que revienta getActive).
export function findDualInProgress(features) {
  return (features ?? []).filter(f => f.status === 'in_progress')
}

// Chequeos de integridad local para `doctor --hook` (pre-commit): sin red, sin
// Jira, sin resolver ticket por feature_list/branch. No repara ni escribe.
export async function hookDoctorFindings(cwd = process.cwd()) {
  const findings = await scanProject(cwd).catch(() => [])
  const gitState = await scanGitState(cwd).catch(() => null)
  const gitProblems = gitState ? gitStateProblems(gitState) : []
  let dual = []
  let featureListError = null
  try {
    dual = findDualInProgress(await readList(cwd))
  } catch (err) {
    featureListError = err.message
    if (!findings.some(f => f.file === 'feature_list.json')) {
      findings.push({ file: 'feature_list.json', jsonError: err.message })
    }
  }
  return {
    findings,
    gitProblems,
    dual,
    featureListError,
    ok: findings.length === 0 && gitProblems.length === 0 && dual.length === 0,
  }
}

export async function doctorCommand(ticketId = null, options = {}) {
  const cwd = process.cwd()

  if (options.json === true) {
    try {
      const { data, warnings, errors } = await buildDoctorJson(cwd)
      const ok = errors.length === 0
      console.log(jsonEnvelope('doctor', { ok, exit: ok ? EXIT_CODES.OK : EXIT_CODES.FAIL, data, warnings, errors }))
      process.exitCode = ok ? EXIT_CODES.OK : EXIT_CODES.FAIL
    } catch (err) {
      console.log(jsonError('doctor', 'doctor_failed', err.message))
      process.exitCode = EXIT_CODES.FAIL
    }
    return
  }

  const fix = options.fix === true
  let manifestValidation = null
  let branchValidation = null
  let configInvalid = false
  let contextMismatch = false
  let legacyDone = 0
  const mcpProblems = []
  console.log(chalk.cyan(`\n── harness doctor${fix ? ' --fix' : ''}: salud del estado ─────────\n`))

  // Hook pre-commit: solo integridad local (sin Jira/red/branch de ticket).
  if (options.hook === true) {
    const res = await hookDoctorFindings(cwd)
    if (res.ok) {
      console.log(chalk.green('  ✓ Estado local sano (hook pre-commit).\n'))
      return
    }
    if (res.findings.length > 0) {
      console.log(chalk.yellow(`  ${res.findings.length} archivo(s) con problemas de estado/JSON:`))
      for (const f of res.findings.slice(0, 20)) {
        const what = [
          f.markers ? 'marcadores de conflicto' : null,
          f.jsonError ? `JSON ilegible (${f.jsonError.slice(0, 80)})` : null,
        ].filter(Boolean).join(' + ')
        console.log(chalk.yellow(`    - ${f.file}${what ? `: ${what}` : ''}`))
      }
    }
    if (res.dual.length > 1) {
      console.log(chalk.red(`  ${res.dual.length} features en in_progress simultáneo: ${res.dual.map(f => f.jira_id).join(', ')}`))
    }
    if (res.gitProblems.length > 0) {
      console.log(chalk.yellow('  Git:'))
      for (const p of res.gitProblems.slice(0, 20)) console.log(chalk.yellow(`    - ${p.detail}`))
    }
    console.log(chalk.gray('  Corrige el estado (harness doctor --fix) y reintenta el commit.\n'))
    process.exitCode = 1
    return
  }

  let featureId = ticketId
  if (!featureId) {
    // getActive truena con >1 in_progress — aquí se diagnostica, no se truena.
    const active = await getActive(cwd).catch(() => null)
    featureId = active?.jira_id ?? null
  } else {
    const found = await getByJiraId(featureId, cwd).catch(() => null)
    if (!found) {
      console.log(chalk.red(`\nFeature no encontrado: ${featureId}. Revisa feature_list.json.\n`))
      process.exit(1)
    }
  }
  if (featureId) console.log(chalk.gray(`  [harness] ticket de referencia: ${featureId}`))

  // A-16: doctor no repara estado de A desde la branch B. Sin --fix solo
  // avisa; con --fix alinea la branch solo si es seguro o falla antes de tocar.
  if (featureId) {
    const context = await resolveTicketContext({ ticketId: featureId, cwd, command: 'doctor' })
    const guard = evaluateTicketContext(context, { mode: fix ? 'auto' : 'read' })
    if (!guard.ok) {
      console.log(chalk.red(`\n✗ ${guard.message}`))
      if (guard.hint) console.log(chalk.yellow(`  ${guard.hint}\n`))
      process.exit(1)
    }
    if (guard.warning) {
      console.log(chalk.yellow(`  ⚠ ${guard.warning}`))
      contextMismatch = true
    }
    if (fix && guard.needsCheckout) {
      try {
        logCheckout(await checkoutTicketBranch(featureId, cwd))
        contextMismatch = false
        console.log(chalk.green(`  ✓ Branch alineada a ${featureId}`))
      } catch (err) {
        console.log(chalk.red(`\n✗ No se pudo alinear la branch a ${featureId}: ${err.message}\n`))
        process.exit(1)
      }
    }
  }

  // Deriva de prompts: el CLI puede haber cambiado el contrato de un rol y el
  // proyecto seguir con el archivo viejo. Solo avisa; no sobrescribe.
  const hasAgentPrompts = await fsExtra.pathExists(join(cwd, '.harness', 'agents', 'prompts'))
  const earlyManifest = await readToolingManifest(cwd).catch(() => null)
  let agentDrift = null
  let docsMaintenanceProblems = []
  let projectConfig = null
  const configFileExists = await fsExtra.pathExists(join(cwd, 'harness.config.json'))
  if (!configFileExists) {
    configInvalid = true
    console.log(chalk.red('  ? No existe harness.config.json'))
    console.log(chalk.gray('    Corre: harness init (o harness setup si el proyecto ya existe)\n'))
  }
  try {
    const { loadHarnessConfig } = await import('../config/loader.js')
    projectConfig = await loadHarnessConfig(cwd)
  } catch (err) {
    if (configFileExists) {
      configInvalid = true
      console.log(chalk.red(`  ? harness.config.json inválida: ${err.message}\n`))
    }
  }

  const agentCapabilityErrors = []
  if (projectConfig) {
    for (const role of Object.keys(ROLE_CAPABILITIES)) {
      const effective = effectiveCapabilities({ config: projectConfig, role })
      for (const error of effective.errors ?? []) {
        agentCapabilityErrors.push(`${role}: ${error}`)
      }
    }
    if (agentCapabilityErrors.length > 0) {
      console.log(chalk.yellow('  ? agents.capabilities:'))
      for (const error of agentCapabilityErrors) console.log(chalk.yellow(`    - ${error}`))
      console.log(chalk.gray('    Corrige harness.config.json ? agents.capabilities\n'))
    }
  }

  // Tablero de readiness: solo lee. Las capacidades opcionales no bloquean;
  // las requeridas por política (p. ej. GitHub con merge_policy=pr) sí.
  let capabilityProblems = []
  if (projectConfig) {
    let mcpConfig = {}
    let mcpPresent = false
    try {
      const { pathExists } = fsExtra
      mcpPresent = await pathExists(join(cwd, 'mcp.config.json'))
      if (mcpPresent) {
        const rawMcp = await fsExtra.readFile(join(cwd, 'mcp.config.json'), 'utf8')
          .then(text => JSON.parse(text.replace(/^\uFEFF/, '')))
        const { McpConfigSchema } = await import('../config/schema.js')
        const parsed = McpConfigSchema.safeParse(rawMcp)
        if (!parsed.success) throw new Error('mcp.config.json inválido')
        mcpConfig = parsed.data
      }
    } catch { /* mcp inválido: se reporta como incompleto */ }
    const caps = evaluateCapabilities({ config: projectConfig, mcp: mcpConfig, mcpPresent })
    printCapabilities(caps)
    capabilityProblems = requiredCapabilityProblems(caps)
    try {
      const { analyzeToken, describeTokenStatus, TOKEN_STATUS } = await import('../auth/tokenDiagnostics.js')
      const { resolveQaEnvironmentMulti } = await import('../qa/environment.js')
      const jiraToken = mcpConfig?.jira?.token
      if (mcpPresent || jiraToken) {
        const diag = analyzeToken(jiraToken)
        console.log(chalk.gray(`  Token Jira: ${describeTokenStatus(diag)}`))
        if ([TOKEN_STATUS.EXPIRED, TOKEN_STATUS.EXPIRING].includes(diag.status)) {
          console.log(chalk.yellow(`    - Token Jira ${describeTokenStatus(diag)}; renueva el token antes de correr gates.`))
        }
      }
      const qaEnv = resolveQaEnvironmentMulti({ config: projectConfig, env: process.env })
      const tokenNames = []
      for (const cred of qaEnv.values?.credentials ?? []) {
        if (cred?.name) tokenNames.push(String(cred.name))
      }
      const tokenEnv = String(qaEnv.values?.token_env ?? '').trim()
      if (tokenEnv) tokenNames.push(tokenEnv)
      for (const name of [...new Set(tokenNames)]) {
        const diag = analyzeToken(process.env[name])
        console.log(chalk.gray(`  Token QA (${name}): ${describeTokenStatus(diag)}`))
        if ([TOKEN_STATUS.EXPIRED, TOKEN_STATUS.EXPIRING].includes(diag.status)) {
          console.log(chalk.yellow(`    - Token QA ${describeTokenStatus(diag)}; los checks que lo usen fallarán como auth_failed.`))
        }
      }
    } catch { /* el diagnóstico de token es best-effort */ }
    const graphify = projectConfig.graphify ?? {}
    if (graphify.enabled) {
      const budget = resolveContextBudget(graphify.context ?? {})
      console.log(chalk.gray(
        `  Graphify contexto: ${Math.round(budget.max_context_fraction * 100)}% de ` +
        `${budget.context_window_tokens} tokens = ${budget.max_tokens} tokens / ` +
        `${budget.max_chars} chars · máx ${budget.max_items} ítem(s)\n`
      ))
    } else {
      console.log(chalk.gray('  Graphify contexto: deshabilitado\n'))
    }
    try {
      const { staleCacheTickets, invalidateGraphifyCaches } = await import('../graphify/migrationState.js')
      const stale = await staleCacheTickets(cwd).catch(() => [])
      if (stale.length > 0) {
        if (fix) {
          const { removed } = await invalidateGraphifyCaches(cwd, stale).catch(() => ({ removed: 0 }))
          console.log(chalk.yellow(`  ⚠ Caches Graphify inválidos: ${stale.length} ticket(s); ${removed} archivo(s) invalidado(s).\n`))
        } else {
          console.log(chalk.yellow(`  ⚠ Caches Graphify inválidos en ${stale.length} ticket(s) (usa --fix para invalidar).\n`))
        }
      }
    } catch { /* best-effort */ }
    try {
      const { graphifyLegacyMetadata } = await import('../migrations/graphify-legacy-metadata.js')
      const legacy = await graphifyLegacyMetadata.detect(cwd).catch(() => false)
      if (legacy) {
        if (fix) {
          const result = await graphifyLegacyMetadata.apply(cwd).catch(() => null)
          if (result?.updated > 0) {
            console.log(chalk.yellow(`  ? Metadata Graphify legacy reparada: ${result.updated} chunk(s).\n`))
          } else {
            console.log(chalk.yellow('  ? Metadata Graphify legacy pendiente (no se pudo reparar; revisa Chroma).\n'))
          }
        } else {
          console.log(chalk.yellow('  ? Metadata Graphify legacy sin status en el core (usa doctor --fix o harness graphify-index --repair-metadata).\n'))
        }
      }
    } catch { /* best-effort */ }
    try {
      const { checkProfileHealth } = await import('../config/profile.js')
      const health = await checkProfileHealth(cwd)
      if (!health.present) {
        console.log(chalk.gray('  Perfil: sin .harness/project-profile.json (se crea con init o setup --apply)\n'))
      } else {
        const extra = [
          health.ambiguous.length ? `ambiguous: ${health.ambiguous.join(', ')}` : null,
          health.stale.length ? `stale: ${health.stale.join(', ')}` : null,
        ].filter(Boolean).join(' · ')
        console.log(chalk.gray(`  Perfil: ${health.entries} entrada(s)${extra ? ` · ${extra}` : ''}\n`))
      }
    } catch { /* perfil best-effort */ }
  }

  if (featureId) {
    const defects = openDefects(await readDefects(featureId, cwd).catch(() => []))
    if (defects.length > 0) {
      console.log(chalk.yellow(`  ⚠ ${defects.length} defecto(s) abiertos con dueño asignado:`))
      for (const defect of defects.slice(0, 10)) {
        console.log(chalk.yellow(`    - ${formatDefect(defect)}`))
      }
      if (defects.length > 10) console.log(chalk.gray(`    ... (+${defects.length - 10} más)`))
      console.log(chalk.gray(`    Artefacto: progress/${featureId}/defects.json\n`))
    }
  }
  if (hasAgentPrompts) {
    try {
      agentDrift = await checkAgentPrompts(cwd, {
        contextDocs: projectConfig?.project?.context_docs,
        contextDocsByRole: projectConfig?.project?.context_docs_by_role,
        docMaintenance: projectConfig?.project?.doc_maintenance,
        docContracts: projectConfig?.project?.doc_contracts,
        promptOverrides: projectConfig?.project?.prompt_overrides,
        manifestHashes: earlyManifest?.hashes ?? {},
      })
    } catch {
      agentDrift = await checkAgentPrompts(cwd, {
        docContracts: projectConfig?.project?.doc_contracts,
        manifestHashes: earlyManifest?.hashes ?? {},
      }).catch(() => null)
    }
  }
  if (agentDrift && (agentDrift.missing.length > 0 || agentDrift.different.length > 0 ||
    (agentDrift.legacy ?? []).length > 0)) {
    console.log(chalk.yellow('  ⚠ Prompts de agente desactualizados o personalizados:'))
    for (const item of agentDrift.missing) {
      console.log(chalk.yellow(`    - falta ${item.file}`))
    }
    for (const item of agentDrift.different) {
      console.log(chalk.yellow(
        `    - ${item.name}.md difiere del generado ` +
        `(disco ${item.actualLength} vs CLI ${item.expectedLength})` +
        (item.customized ? ' [personalizado]' : ' [generado obsoleto]')
      ))
    }
    for (const item of agentDrift.legacy ?? []) {
      console.log(chalk.yellow(
        `    - ${item.name}.md es un override legacy: no verificable contra el generado. ` +
        'Migralo a prompt_overrides versionado.'
      ))
    }
    console.log(chalk.gray('    Revisa el diff y corre: harness regenerate-agents --check\n'))
  }

  // Context docs: existencia, seed y versión de template. No valida contenido
  // semántico; eso queda en el reviewer/proyecto.
  try {
    const docsCheck = await checkContextDocs(cwd, {
      globalDocs: projectConfig?.project?.context_docs,
      byRole: projectConfig?.project?.context_docs_by_role,
      maintenance: projectConfig?.project?.doc_maintenance,
      contracts: mergeDocContracts(projectConfig?.project?.doc_contracts),
    })
    docsMaintenanceProblems = docsCheck.maintenanceProblems ?? []
    if (docsCheck.warnings.length > 0) {
      console.log(chalk.yellow('  ? Context docs:'))
      for (const warning of docsCheck.warnings) console.log(chalk.yellow(`    - ${warning}`))
      console.log(chalk.gray('    Revisa el template/contrato y corre: harness regenerate-agents\n'))
    }
    if (docsMaintenanceProblems.length > 0) {
      console.log(chalk.yellow('  ? project.doc_maintenance:'))
      for (const problem of docsMaintenanceProblems) console.log(chalk.yellow(`    - ${problem}`))
      console.log(chalk.gray('    Corrige las claves/maintainer/updateWhen en harness.config.json\n'))
    }
    const { lessonsContractWarnings } = await import('../scaffold/docContracts.js')
    const lessonWarnings = lessonsContractWarnings(
      projectConfig?.project?.doc_contracts ?? {},
      projectConfig?.project?.doc_maintenance ?? {}
    )
    if (lessonWarnings.length > 0) {
      console.log(chalk.yellow('  ? Lecciones (contrato):'))
      for (const warning of lessonWarnings) console.log(chalk.yellow(`    - ${warning}`))
      console.log(chalk.gray('    Declara maintainer/updateWhen del doc de lecciones en harness.config.json\n'))
    }

    // Docs custom: descubrir docs/** y comparar contra el registro.
    const { planProjectDocContracts } = await import('../scaffold/docDiscovery.js')
    const { validateDocContracts } = await import('../scaffold/docContracts.js')
    const project = projectConfig?.project ?? {}
    const plan = await planProjectDocContracts(cwd, project)
    const missing = Object.keys(plan.missing ?? {})
    if (missing.length > 0) {
      console.log(chalk.yellow('  ? Docs sin contrato:'))
      for (const doc of missing) console.log(chalk.yellow(`    - ${doc}`))
      console.log(chalk.gray('    Agrégalos con: harness setup --apply\n'))
    }
    const ownership = validateDocContracts({
      contracts: mergeDocContracts(project.doc_contracts),
      maintenance: project.doc_maintenance,
    })
    if (ownership.errors.length > 0 || ownership.warnings.length > 0) {
      console.log(chalk.yellow('  ? Ownership de docs:'))
      for (const issue of [...ownership.errors, ...ownership.warnings]) {
        console.log(chalk.yellow(`    - ${issue}`))
      }
      console.log(chalk.gray('    Corrige project.doc_contracts/doc_maintenance en harness.config.json\n'))
    }

    const { detectPending } = await import('../migrations/registry.js')
    const pendingMigrations = await detectPending(cwd)
    console.log(chalk.gray(
      `  Modo contratos: qa=${projectConfig?.qa?.acceptance_contract ?? 'legacy'} ` +
      `core=${projectConfig?.core?.review ?? 'warn'} ` +
      `doc=${projectConfig?.project?.doc_review ?? 'warn'}`
    ))
    if (pendingMigrations.length > 0) {
      console.log(chalk.yellow(`  ? Migraciones pendientes: ${pendingMigrations.join(', ')}`))
      console.log(chalk.gray('    Aplicá con: harness migrate --apply o harness setup --apply --strict\n'))
    }
  } catch { /* doctor no falla por context docs */ }

  // Estado durable y frontera source/no-source. El doctor repara lo que el
  // CLI puede reconstruir (state.json, manifest) y avisa de lo que requiere
  // migración humana (feature_list trackeado, frontera sin declarar).
  try {
    const features = await readList(cwd)
    const started = features.filter(f => ['spec_ready', 'in_progress', 'paused', 'blocked'].includes(f.status))
    for (const f of started) {
      const state = await readTicketState(f.jira_id, cwd).catch(() => null)
      if (!state) {
        console.log(chalk.yellow(`  ⚠ ${f.jira_id}: falta progress/${f.jira_id}/state.json`))
        if (fix) {
          await ensureTicketState(f.jira_id, { cwd, feature: f })
          console.log(chalk.green(`  ✓ ${f.jira_id}: state.json reconstruido`))
        }
      } else {
        console.log(chalk.gray(`  · ${f.jira_id}: fase ${ticketPhase(state)}`))
      }
    }
    // A-11: tickets cerrados con el flujo anterior no tienen state.json ni
    // qa_approval.json. Se mantienen legibles y no se re-validan (Gate 1 ya
    // omite métricas para `done`); solo se informa para que no parezca deriva.
    for (const f of features.filter(x => x.status === 'done')) {
      const state = await readTicketState(f.jira_id, cwd).catch(() => null)
      const approval = await fsExtra.pathExists(
        join(cwd, 'progress', f.jira_id, 'qa_approval.json')
      )
      if (!state || !approval) legacyDone++
    }
    if (legacyDone > 0) {
      console.log(chalk.gray(
        `  · ${legacyDone} ticket(s) cerrados legacy sin state.json/qa_approval.json (no se re-validan)`
      ))
    }
  } catch { /* feature_list ilegible: lo reporta scanProject */ }

  try {
    const boundary = await loadProjectBoundary(cwd)
    if (!boundary.explicitSource) {
      console.log(chalk.yellow('  ⚠ Frontera source/no-source no declarada en harness.config.json'))
      console.log(chalk.gray('    Corre: harness setup --check  (o /harness-setup) para clasificar una vez'))
    }
    const manifest = await readToolingManifest(cwd)
    if (!manifest) {
      console.log(chalk.yellow('  ⚠ Falta .harness/tooling.json (manifest de tooling generado)'))
      if (fix) {
        await ensureToolingManifest(cwd)
        console.log(chalk.green('  ✓ .harness/tooling.json creado'))
      }
    } else {
      const tooling = await toolingNeedsRefresh(cwd).catch(() => null)
      if (tooling?.needed) {
        console.log(chalk.yellow(`  ⚠ Tooling generado desactualizado: ${tooling.reason}`))
        if (tooling.stale?.length) {
          for (const file of tooling.stale.slice(0, 8)) console.log(chalk.gray(`    - ${file}`))
        }
        if (fix) {
          // A-01: `doctor --fix` no puede pisar prompts personalizados sin
          // confirmación explícita. La bandera es la vía no interactiva.
          let allowPromptOverwrite = options.forcePrompts === true
          const customPrompts = (agentDrift?.different ?? []).filter(item => item.customized)
          if (!allowPromptOverwrite && customPrompts.length > 0 && process.stdin.isTTY === true) {
            const { default: inquirer } = await import('inquirer')
            const { confirm } = await inquirer.prompt([{
              type: 'confirm',
              name: 'confirm',
              message:
                `${customPrompts.length} prompt(s) difieren del generado. ` +
                `¿Sobrescribirlos con la versión del CLI?`,
              default: false,
            }])
            allowPromptOverwrite = confirm
          }
          const regenerated = await ensureToolingAfterCheckout(cwd, {
            force: true,
            allowPromptOverwrite,
          })
          if ((regenerated.protectedPrompts ?? []).length > 0) {
            console.log(chalk.yellow(
              `  ⚠ Prompts personalizados preservados (${regenerated.protectedPrompts.length}). ` +
              `Declara los roles en project.prompt_overrides o usa --force-prompts.`
            ))
          } else if (regenerated.promptCheckFailed) {
            console.log(chalk.yellow(
              '  ⚠ No se pudo verificar la deriva de prompts; no se tocó ninguno. ' +
              'Revisa permisos o usa --force-prompts.'
            ))
          } else {
            console.log(chalk.green('  ✓ Tooling regenerado desde los roles del CLI'))
          }
        } else {
          console.log(chalk.gray('    Corre: harness regenerate-agents  (o harness doctor --fix)'))
        }
      }
    }
    // Config local: parseable y con deploy targets visibles tras el merge.
    try {
      const { loadHarnessConfig } = await import('../config/loader.js')
      const merged = await loadHarnessConfig(cwd)
      const rawConfig = await fsExtra.readFile(join(cwd, 'harness.config.json'), 'utf8')
        .then(text => JSON.parse(text.replace(/^\uFEFF/, '')))
        .catch(() => ({}))
      const localConfig = await fsExtra.readFile(join(cwd, 'harness.config.local.json'), 'utf8')
        .then(text => JSON.parse(text.replace(/^\uFEFF/, '')))
        .catch(() => ({}))
      const hasDeploySection = Object.prototype.hasOwnProperty.call(rawConfig, 'deploy') ||
        Object.prototype.hasOwnProperty.call(localConfig, 'deploy')
      // Config mergeada: `enabled` y `targets` deben leerse de la misma capa
      // efectiva, no mezclar raw con merged (doctor mostraba estados falsos).
      const deployDisabled = merged.deploy?.enabled === false
      const targetCount = merged.deploy?.targets?.length ?? 0
      if (!hasDeploySection) {
        console.log(chalk.yellow('  ⚠ No existe la sección deploy en harness.config.json'))
        console.log(chalk.gray('    Configúrala con harness setup o en harness.config.local.json'))
      } else if (deployDisabled) {
        console.log(chalk.gray('  · deploy: no aplica (enabled=false)'))
      } else if (targetCount === 0) {
        console.log(chalk.yellow('  ⚠ deploy.targets vacío: `harness deploy` no tiene destinos'))
        console.log(chalk.gray('    Configúralos con harness setup o harness deploy-config --add'))
      } else {
        console.log(chalk.gray(`  · deploy.targets: ${targetCount} destino(s)`))
      }
      // A-02: la base configurada debe ser el default real del remoto, pero
      // doctor no reescribe: la decisión es humana (setup).
      const mcpServerNames = Object.keys(merged.mcp?.servers ?? {})
      if (mcpServerNames.length > 0) {
        console.log(chalk.gray(`  · mcp.servers: ${mcpServerNames.join(', ')}`))
        if (options.deep === true) {
          const { loadMcpConfig } = await import('../config/loader.js')
          const { checkMcpServers } = await import('../mcp/broker.js')
          const mcpSecret = await loadMcpConfig(cwd).catch(() => ({}))
          const checks = await checkMcpServers({ cwd, harness: merged, mcpConfig: mcpSecret })
          for (const item of checks) {
            if (item.ok) {
              console.log(chalk.green(
                `  ✓ mcp.${item.name} [${item.transport}]: ${item.tool_count} tool(s) ` +
                `(read ${item.read_count}, write ${item.write_count})`
              ))
            } else {
              mcpProblems.push(`${item.name}: ${item.error}`)
              console.log(chalk.red(`  ✗ mcp.${item.name}: ${item.error}`))
            }
          }
        }
      }
      if (featureId) {
        try {
          const { readClosureJournal } = await import('../state/closureJournal.js')
          const journal = await readClosureJournal(cwd, featureId)
          if (journal?.phase === 'failed') {
            console.log(chalk.yellow(
              `  ⚠ Cierre post-merge pendiente para ${featureId}: ${journal.error ?? 'bookkeeping falló'}`
            ))
            console.log(chalk.gray(`    Re-corre: harness approve merge ${featureId} --resume-closure`))
          }
        } catch { /* best-effort */ }
      }
      const { checkBaseBranch } = await import('../git/branches.js')
      branchValidation = await checkBaseBranch(
        cwd,
        merged.project?.base_branch || merged.project?.default_branch || ''
      ).catch(() => null)
      if (branchValidation && !branchValidation.ok) {
        console.log(chalk.red(`  ✗ base_branch: ${branchValidation.message}`))
        console.log(chalk.gray('    Decidí con: harness setup  (setup no pisa una base ya declarada)'))
      }
      const { validateProjectManifest, npxPackagesFromQaMatrix, validateToolVersions } = await import('../project/manifestValidation.js')
      manifestValidation = await validateProjectManifest(cwd, merged)
      for (const error of manifestValidation.errors) {
        console.log(chalk.red(`  ✗ manifiesto: ${error}`))
      }
      for (const warning of manifestValidation.warnings) {
        console.log(chalk.yellow(`  ⚠ manifiesto: ${warning}`))
      }
      // A-12: si la matriz invoca `npx <paquete>` y el paquete declarado no
      // está instalado localmente (o su versión no coincide), npx puede
      // resolver otra versión global en silencio.
      if (featureId) {
        const matrixPath = join(cwd, 'progress', featureId, 'qa_matrix.json')
        if (await fsExtra.pathExists(matrixPath)) {
          const matrix = await fsExtra.readFile(matrixPath, 'utf8')
            .then(text => JSON.parse(text.replace(/^\uFEFF/, '')))
            .catch(() => null)
          if (matrix) {
            const tools = await validateToolVersions(cwd, npxPackagesFromQaMatrix(matrix)).catch(() => null)
            for (const warning of tools?.warnings ?? []) {
              console.log(chalk.yellow(`  ⚠ herramienta: ${warning}`))
            }
          }
        }
      }
    } catch (err) {
      configInvalid = true
      console.log(chalk.red(`  ✗ Config de proyecto/local inválida: ${err.message}`))
    }
    try {
      const { default: simpleGit } = await import('simple-git')
      const git = simpleGit(cwd)
      if (await git.checkIsRepo().catch(() => false)) {
        const trackedFeatureList = await git.raw(['ls-files', '--error-unmatch', 'feature_list.json']).catch(() => null)
        if (trackedFeatureList) {
          console.log(chalk.yellow('  ⚠ feature_list.json está trackeado; es proyección local, no se commitea'))
          console.log(chalk.gray('    Corre: harness setup --apply  (lo saca del índice sin borrar el archivo)'))
        }
        // A-06: la config es source exception y nunca se stashea; un cambio
        // sin commitear debe verse, no quedar silencioso.
        const configDirty = (await git.raw(['status', '--porcelain', '--', 'harness.config.json']).catch(() => '')).trim()
        if (configDirty) {
          console.log(chalk.yellow('  ⚠ harness.config.json tiene cambios sin commitear (no se stashea)'))
          console.log(chalk.gray('    Commitea la config antes de cambiar de rama para no bloquear el checkout'))
        }
        // A-14: el estado local nunca debe quedar en el índice. Un stash legacy
        // puede reinyectarlo; doctor --fix lo destrackea sin tocar el archivo.
        const trackedLocalState = (await git.raw(['ls-files', '--', ...LOCAL_STATE_PATHS]).catch(() => ''))
          .split('\n').map(s => s.trim()).filter(Boolean)
        if (trackedLocalState.length > 0) {
          console.log(chalk.yellow(
            `  ⚠ estado local trackeado (${trackedLocalState.join(', ')}); debe salir del índice`
          ))
          if (fix) {
            for (const rel of trackedLocalState) {
              await git.raw(['reset', '-q', '--', rel]).catch(() => {})
              await git.raw(['rm', '--cached', '-f', '--ignore-unmatch', '--', rel]).catch(() => {})
            }
            console.log(chalk.green('  ✓ estado local destrackeado (working tree intacto)'))
          } else {
            console.log(chalk.gray('    Corre: harness doctor --fix'))
          }
        }
        const tracked = (await git.raw(['ls-files'])).split('\n').map(s => s.trim()).filter(Boolean)
        const classified = await classifyProjectPaths(tracked, { cwd })
        const trackedNonSource = classified.filter(c => c.category === 'non_source' || c.category === 'tooling' || c.category === 'ignored')
        if (trackedNonSource.length > 0) {
          console.log(chalk.yellow(`  ⚠ ${trackedNonSource.length} archivo(s) non-source trackeados (deben salir del índice):`))
          for (const item of trackedNonSource.slice(0, 10)) {
            console.log(chalk.gray(`    - ${item.path}: ${item.reason}`))
          }
          if (trackedNonSource.length > 10) console.log(chalk.gray(`    ... (+${trackedNonSource.length - 10} más)`))
          console.log(chalk.gray('    Corre: harness setup --apply'))
        }
      }
    } catch { /* sin git: solo diagnóstico de config */ }
  } catch (err) {
    // Frontera/config ilegible: no puede terminar en verde.
    configInvalid = true
    console.log(chalk.red(`  ✗ Estado de configuración ilegible: ${err.message}`))
  }

  // Hooks de indexación: si Graphify está activo pero los hooks no existen,
  // el índice se queda viejo sin que nadie lo note.
  try {
    const { loadConfig } = await import('../config/loader.js')
    const { harness } = await loadConfig(cwd)
    if (harness?.graphify?.enabled) {
      const fsExtra = (await import('fs-extra')).default
      const joinPath = (await import('path')).join
      const hooksDir = joinPath(cwd, '.git', 'hooks')
      const expected = ['post-commit', 'post-merge', 'pre-commit']
      const missing = []
      for (const hook of expected) {
        const file = joinPath(hooksDir, hook)
        if (!await fsExtra.pathExists(file)) {
          missing.push(hook)
          continue
        }
        const text = await fsExtra.readFile(file, 'utf8').catch(() => '')
        if (hook === 'pre-commit') {
          if (!text.includes('harness doctor')) missing.push(hook)
        } else if (!text.includes('graphify-index') || !text.includes('--background')) {
          missing.push(hook)
        }
      }
      if (missing.length > 0) {
        console.log(chalk.yellow(
          `  ⚠ Graphify activo pero hook(s) sin indexar: ${missing.join(', ')}. ` +
          `Re-instala con harness init o cambia el hook a "harness graphify-index --level 2 --background".`
        ))
        if (fix) {
          const { installGitHooks } = await import('../graphify/hooks.js')
          await installGitHooks(cwd)
          console.log(chalk.green('  ✓ Hooks de indexación instalados/reparados sin prompt'))
        }
      }
    }
  } catch { /* sin config/Jira: doctor sigue con el estado local */ }

  let findings = await scanProject(cwd)
  let gitState = await scanGitState(cwd)
  let gitProblems = gitStateProblems(gitState)

  if (findings.length === 0 && gitProblems.length === 0 && !configInvalid && !contextMismatch &&
      (!manifestValidation || manifestValidation.ok) &&
      (!branchValidation || branchValidation.ok) &&
      capabilityProblems.length === 0 &&
      agentCapabilityErrors.length === 0 &&
      docsMaintenanceProblems.length === 0 &&
      mcpProblems.length === 0) {
    console.log(chalk.green('  ✓ Estado sano: sin JSON ilegible, marcadores, conflictos ni merge/rebase en curso.\n'))
    if (fix) {
      const { pruneHarnessStashes, formatPruneResult } = await import('../git/stashPrune.js')
      const pruned = await pruneHarnessStashes(cwd, { requireClean: true }).catch(() => null)
      if (pruned && (pruned.dropped.length || pruned.kept.length)) {
        console.log(chalk.cyan('  Stashes del CLI — limpieza segura:'))
        for (const line of formatPruneResult(pruned)) {
          console.log(chalk.gray(`    ${line}`))
        }
        console.log()
      }
    }
    // Visibilidad: sin esto, el trabajo que quedó en un harness-auto-stash es
    // invisible (el auto-resolve solo mira los stashes cuando ya hay findings).
    const pending = await findHarnessStashes(cwd).catch(() => [])
    if (pending.length) {
      console.log(chalk.yellow(`  ! ${pending.length} stash(es) del CLI pendientes (trabajo no restaurado):`))
      for (const s of pending.slice(0, 10)) console.log(chalk.gray(`    ${s.ref}  ${s.message}`))
      console.log(chalk.gray('    Ver/recuperar: harness stash show <ref> · harness stash apply <ref>\n'))
    }
    return
  }

  if (findings.length > 0) {
    console.log(chalk.yellow(`  ${findings.length} archivo(s) con problemas:\n`))
    for (const f of findings) {
      const what = [
        f.markers ? 'marcadores de conflicto' : null,
        f.jsonError ? `JSON ilegible (${f.jsonError.slice(0, 80)})` : null,
      ].filter(Boolean).join(' + ')
      console.log(chalk.yellow(`    - ${f.file}: ${what}${f.repairable ? '' : ' (solo mano)'}`))
    }
    console.log()
  }

  if (gitProblems.length > 0) {
    console.log(chalk.yellow('  Git:'))
    for (const p of gitProblems) {
      console.log(chalk.yellow(`    - ${p.detail}${p.repairable ? ' (reparable: solo estado)' : ' (a mano)'}`))
    }
    console.log()
  }

  if (!fix) {
    if (findings.length > 0 || gitProblems.length > 0 || configInvalid || contextMismatch ||
        (manifestValidation && !manifestValidation.ok) ||
        (branchValidation && !branchValidation.ok) ||
        capabilityProblems.length > 0 ||
        agentCapabilityErrors.length > 0 ||
        docsMaintenanceProblems.length > 0 ||
        mcpProblems.length > 0) {
      process.exitCode = 1
    }
    console.log(chalk.gray('  Modo diagnóstico (sin cambios). Para reparar lo reparable: harness doctor --fix\n'))
    return
  }

  let allOk = true
  if (configInvalid) allOk = false
  if (contextMismatch) allOk = false
  if (manifestValidation && !manifestValidation.ok) allOk = false
  if (branchValidation && !branchValidation.ok) allOk = false
  if (capabilityProblems.length > 0) allOk = false
  if (agentCapabilityErrors.length > 0) allOk = false
  if (docsMaintenanceProblems.length > 0) allOk = false
  if (mcpProblems.length > 0) allOk = false

  // 1. Reparar SOLO estado/tooling de Git. Nunca resuelve código ni aborta
  // merge/rebase: eso queda para el humano.
  if (gitProblems.length > 0) {
    const repair = await repairGitState(cwd, gitState)
    for (const action of repair.actions) console.log(chalk.green(`  ✓ ${action}`))
    for (const file of repair.manual) {
      console.log(chalk.yellow(`  ○ ${file}: conflicto no auto-fusionable — resuélvelo a mano.`))
      allOk = false
    }
    gitState = await scanGitState(cwd)
    gitProblems = gitStateProblems(gitState)
    for (const p of gitProblems) {
      console.log(chalk.yellow(`  ○ ${p.detail} — a mano`))
      allOk = false
    }
    // Los conflictos de estado ya resueltos dejan de aparecer en scanProject.
    findings = await scanProject(cwd)
  }

  // 2. Reparar findings de estado con el stash del CLI (si queda algo).
  if (findings.length > 0) {
    const stashes = await findHarnessStashes(cwd)
    if (stashes.length === 0) {
      for (const f of findings) {
        console.log(chalk.yellow(`  ○ ${f.file}: sin stash harness-auto-stash — resuélvelo a mano.`))
        allOk = false
      }
    } else {
      // El más reciente primero (stash@{0} es el último creado).
      const stashRef = stashes[0].ref
      console.log(chalk.gray(`  Fusionando contra ${stashRef} (${stashes[0].message})\n`))
      for (const f of findings.filter(x => x.repairable)) {
        const res = await repairFromStash(cwd, f.file, stashRef, featureId)
        if (res.repaired) console.log(chalk.green(`  ✓ ${res.detail}`))
        else {
          console.log(chalk.yellow(`  ○ ${res.detail}`))
          allOk = false
        }
      }
      for (const f of findings.filter(x => !x.repairable)) {
        console.log(chalk.yellow(`  ○ ${f.file}: sin regla de fusión — resuélvelo a mano y re-corre.`))
        allOk = false
      }
    }
  }

  // Verificación final: el proyecto debe leerse limpio.
  try {
    await readList(cwd)
    console.log(chalk.green('\n  ✓ feature_list.json se lee limpio.'))
  } catch (err) {
    console.log(chalk.red(`\n  ✗ Sigue ilegible: ${err.message}`))
    allOk = false
  }

  // Regla dual in_progress: lo que revienta getActive. Se cruza con Jira vivo
  // (status_map de tu config) para proponer cuál es el real — sin ese cruce
  // se arreglaría el equivocado.
  try {
    const features = await readList(cwd)
    const dual = findDualInProgress(features)
    if (dual.length > 1) {
      console.log(chalk.red(`\n  ✗ ${dual.length} features en in_progress (getActive reventará):`))
      const suggestions = []
      for (const f of dual) {
        let live = '?', suggested = 'spec_ready'
        try {
          const { loadConfig } = await import('../config/loader.js')
          const { initJiraClient, getTicket } = await import('../jira/client.js')
          const { normalizeJiraStatus } = await import('../jira/diff.js')
          const { mcp, harness } = await loadConfig(cwd)
          initJiraClient(mcp)
          const t = await getTicket(f.jira_id)
          live = t.fields.status.name
          suggested = normalizeJiraStatus(live, harness?.jira?.status_map ?? {}, f.ticket_type ?? 'Story')
        } catch { /* sin Jira: diagnóstico sin sugerencia */ }
        suggestions.push({ f, live, suggested })
        console.log(chalk.yellow(`    - ${f.jira_id} (Jira: ${live} → sugiere: ${suggested})`))
      }
      const interactive = process.stdin.isTTY === true
      if (fix && interactive) {
        const { default: inquirer } = await import('inquirer')
        const { choice } = await inquirer.prompt([{
          type: 'list', name: 'choice',
          message: '¿Cuál es el feature realmente activo?',
          choices: [
            ...suggestions.map(s => ({ name: `${s.f.jira_id} (Jira: ${s.live})`, value: s.f.jira_id })),
            { name: 'Ninguno — dejar como está', value: null },
          ],
        }])
        if (choice) {
          const { appendHistory } = await import('../state/progress.js')
          const updated = features.map(feat => {
            if (feat.jira_id === choice || feat.status !== 'in_progress') return feat
            const sug = suggestions.find(s => s.f.jira_id === feat.jira_id)
            return { ...feat, status: sug?.suggested ?? 'spec_ready' }
          })
          await writeList(updated, cwd)
          await appendHistory(`[harness doctor] dual in_progress resuelto: activo real ${choice}`, cwd)
          console.log(chalk.green(`  ✓ Activo real: ${choice} (los demás ajustados según Jira)`))
        } else {
          allOk = false
        }
      } else {
        if (!fix) console.log(chalk.gray('  Modo diagnóstico. Con --fix y menú interactivo se resuelve guiado.'))
        else console.log(chalk.gray('  Sin menú interactivo o sin Jira: elige el real a mano en feature_list.json.'))
        allOk = false
      }
    }
  } catch { /* ilegible ya reportado arriba */ }

  try {
    const { data } = await buildDoctorJson(cwd)
    const versioning = data?.versioning
    const targets = Object.entries(versioning?.targets ?? {})
    const decisions = versioning?.decisions ?? []
    const issues = versioning?.issues ?? []
    if (targets.length > 0 || decisions.length > 0 || issues.length > 0) {
      console.log(chalk.cyan('\n  Version targets:'))
      if (targets.length === 0) console.log(chalk.gray('    (sin targets declarados)'))
      for (const [id, cfg] of targets) {
        console.log(`    - ${id}: owner=${cfg.owner ?? 'project'}` +
          `${cfg.executor ? ` · executor=${cfg.executor}` : ''}` +
          `${cfg.source ? ` · source=${cfg.source}` : ''}`)
      }
      for (const decision of decisions) {
        console.log(`    ${decision.target}: ${decision.operation}` +
          `${decision.part ? `/${decision.part}` : ''}` +
          `${decision.value ? `=${decision.value}` : ''}` +
          ` (owner=${decision.owner}, source=${decision.source})`)
      }
      for (const issue of issues) {
        console.log(chalk.yellow(`    ⚠ ${issue}`))
        allOk = false
      }
    }
  } catch { /* doctor no debe romper por versioning ausente */ }

  if (!allOk) process.exit(1)
  console.log(chalk.green('  ✓ Proyecto sano. Siguiente: harness approve merge (o recover si el PR choca).\n'))
}
