import chalk from 'chalk'
import fsExtra from 'fs-extra'
import { join } from 'path'
import {
  loadHarnessConfig,
  saveHarnessConfig,
  saveLocalConfig,
  saveMcpConfig,
  loadEffectiveConfig,
} from '../config/loader.js'
import { McpConfigSchema } from '../config/schema.js'
import { wizardMcpSecrets } from '../config/secretsWizard.js'
import { upsertEnvFile } from '../config/envFile.js'
import { wizardMcpServers } from '../mcp/wizard.js'
import {
  SETUP_DIR,
  FACTS_FILE,
  PLAN_FILE,
  collectSetupFacts,
  buildObservations,
  configDigest,
} from '../setup/observations.js'
import { buildProposal, buildSetupPlan, setupDrift } from '../setup/proposal.js'
import {
  readPlan,
  writePlan,
  refreshPlan,
  markApplied,
  requiredPending,
  hasAcceptedDecision,
  setDecision,
  planStaleness,
} from '../setup/plan.js'
import { applySetupPlan } from '../setup/apply.js'
import { readProfile, writeProfile } from '../config/profile.js'
import { buildDetectedProfile } from '../config/profileDetect.js'
import { ingestProfileProposals } from '../config/profileProposal.js'
import { detectQaEnvironment, detectQuality, detectRunnerSelect, detectCoverageFile, detectProjectDocs } from '../setup/detection.js'
import { detectRunner } from '../qa/runnerDetect.js'
import {
  readJsonIfExists,
  writeJson,
  backupFiles,
  restoreBackups,
  backupStamp,
  isTracked,
} from '../setup/files.js'
import {
  evaluateCapabilities,
  printCapabilities,
  requiredCapabilityProblems,
} from '../setup/capabilities.js'
import { TOOLING_MANIFEST_FILE } from '../project/tooling.js'
import { resolveContextBudget } from '../graphify/budget.js'

const { pathExists } = fsExtra

// Compatibilidad con imports existentes (tests, doctor).
export { collectSetupFacts, buildSetupPlan, setupDrift, applySetupPlan }
export { SETUP_DIR, FACTS_FILE, PLAN_FILE }

// ─── Presentación ───────────────────────────────────────────────────────────

function printPlan(plan) {
  console.log(chalk.cyan('\n── harness setup: propuesta ────────────────────────\n'))
  console.log(`  source_paths:       ${plan.source_paths.length ? plan.source_paths.join(', ') : chalk.yellow('ninguno')}`)
  console.log(`  source_exceptions:  ${plan.source_exceptions.length} archivo(s)`)
  console.log(`  non_source_paths:   ${plan.non_source_paths.length} root(s)`)
  console.log(`  base_branch:        ${plan.base_branch || chalk.yellow('(pendiente)')}  ${chalk.gray(`[${plan.sources?.['project.base_branch'] ?? '?'}]`)}`)
  console.log(`  branch_source:      ${plan.branch_source}`)
  console.log(`  require_clean_base: ${plan.require_clean_base}`)
  if (plan.merge_policy) console.log(`  merge_policy:       ${plan.merge_policy}`)
  console.log(`  .gitignore:         ${plan.gitignore_additions.length} entrada(s)`)
  console.log(`  salen del índice:   ${plan.git_rm_cached.length} archivo(s)`)
  if (plan.git_rm_cached.length > 0) {
    for (const file of plan.git_rm_cached.slice(0, 15)) console.log(chalk.gray(`    - ${file}`))
    if (plan.git_rm_cached.length > 15) console.log(chalk.gray(`    ... (+${plan.git_rm_cached.length - 15} más)`))
  }
  printDecisionState(plan)
  for (const warning of plan.warnings ?? []) console.log(chalk.yellow(`  ⚠ ${warning}`))
  console.log()
}

function printDecisionState(plan) {
  for (const conflict of plan.conflicts ?? []) {
    console.log(chalk.yellow(
      `  ⚠ conflicto ${conflict.field}: declarado "${conflict.declared}", observado "${conflict.observed}"`
    ))
  }
  for (const item of plan.pending_decisions ?? []) {
    const tone = item.required ? chalk.yellow : chalk.gray
    const kind = item.required ? 'decisión requerida' : 'propuesta'
    console.log(tone(`  · ${kind}: ${item.field} — ${item.reason}`))
  }
  for (const adoption of plan.adoptions ?? []) {
    console.log(chalk.gray(`  · se adopta ${adoption.field}=${adoption.value} (${adoption.source})`))
  }
}

function printGraphifyContext(config = {}) {
  const graphify = config.graphify ?? {}
  if (graphify.enabled !== true) {
    console.log(chalk.gray('  Graphify: deshabilitado\n'))
    return
  }
  const budget = resolveContextBudget(graphify.context ?? {})
  const pct = Math.round(budget.max_context_fraction * 100)
  console.log(chalk.cyan(
    `  Graphify: ${pct}% de ${budget.context_window_tokens} tokens = ` +
    `${budget.max_tokens} tokens / ${budget.max_chars} chars · ` +
    `máx ${budget.max_items} ítem(s)`
  ))
  if (!graphify.context) {
    console.log(chalk.yellow(
      '  ⚠ Graphify habilitado sin graphify.context: usando defaults. ' +
      'Seleccioná "Graphify / presupuesto de contexto" para declararlo explícitamente.'
    ))
  }
  console.log()
}

// ─── Contexto ───────────────────────────────────────────────────────────────

async function loadContext(cwd) {
  if (!await pathExists(join(cwd, 'harness.config.json'))) {
    throw new Error('No hay harness.config.json. Corre primero: harness init')
  }
  const config = await readJsonIfExists(cwd, 'harness.config.json')
  // Validación de schema, sin overlay local.
  await loadHarnessConfig(cwd, { mergeLocal: false })

  let local = {}
  try { local = await readJsonIfExists(cwd, 'harness.config.local.json') ?? {} }
  catch (err) { throw new Error(`harness.config.local.json inválido: ${err.message}`) }

  let mcp = {}
  let mcpInvalid = false
  const mcpPresent = await pathExists(join(cwd, 'mcp.config.json'))
  if (mcpPresent) {
    try { mcp = await readJsonIfExists(cwd, 'mcp.config.json') ?? {} }
    catch { mcpInvalid = true }
    if (!mcpInvalid && !McpConfigSchema.safeParse(mcp).success) mcpInvalid = true
  }

  const facts = await collectSetupFacts(cwd)
  const observations = buildObservations(facts, config)
  return { config, local, mcp, mcpPresent, mcpInvalid, facts, observations }
}

async function readMergedConfig(cwd, fallback = {}) {
  try { return await loadHarnessConfig(cwd) }
  catch { return fallback }
}

function evaluateCaps(cwd, ctx) {
  return readMergedConfig(cwd, ctx.config).then(merged =>
    evaluateCapabilities({
      config: merged,
      mcp: ctx.mcp,
      mcpPresent: ctx.mcpPresent,
    })
  )
}

async function readClassification(cwd, options) {
  if (!options.classification) return {}
  return readJsonIfExists(cwd, options.classification).then(v => v ?? {})
}

// ─── Artefactos ─────────────────────────────────────────────────────────────

// F4: materializa `.harness/project-profile.json` con DETECCIONES REALES (nunca
// defaults). Solo si falta. Best-effort: no rompe setup si falla.
async function ensureProfileMaterialized(cwd) {
  try {
    if (await readProfile(cwd)) return false
    const effective = await loadEffectiveConfig(cwd)
    const profile = await buildDetectedProfile({ cwd, config: effective.effective, hashes: effective.hashes })
    await writeProfile(cwd, profile)
    return true
  } catch {
    return false
  }
}

async function writeArtifacts(cwd, existingPlan, { facts, config, classification, decisions }) {
  const observations = buildObservations(facts, config)
  const proposal = buildProposal(facts, { config, classification, decisions })
  await writeJson(cwd, FACTS_FILE, facts)
  let doc = refreshPlan(existingPlan, { observations, proposal })
  doc = { ...doc, decisions: decisions ?? doc.decisions ?? {} }
  // Perfil: ingesta propuestas de agentes (WP0.6 / M18.6) en sections.profile.
  try {
    const profile = await readProfile(cwd)
    const ingested = await ingestProfileProposals(cwd, { profile, config })
    doc = {
      ...doc,
      sections: {
        ...doc.sections,
        profile: {
          fields: Object.fromEntries(ingested.fields.map(f => [f.field, f])),
          pending: ingested.pending,
          stale: ingested.stale,
          errors: ingested.errors,
        },
      },
    }
  } catch { /* el perfil es best-effort; no rompe setup */ }
  // Detecciones (F7): entorno, quality e impacto. Solo propuestas; `--apply`
  // escribe lo inequívoco (ver applyDetectedConfig).
  try {
    const [environment, quality, runner, projectDocs] = await Promise.all([
      detectQaEnvironment(cwd).catch(() => null),
      detectQuality(cwd, config).catch(() => null),
      detectRunner({ cwd, config }).catch(() => null),
      detectProjectDocs(cwd, config?.project).catch(() => null),
    ])
    doc = {
      ...doc,
      sections: {
        ...doc.sections,
        environment: environment ?? {},
        docs: projectDocs ?? {},
        quality: quality ?? { checks: [], source: 'none' },
        impact: {
          select: detectRunnerSelect(runner?.chosen) ?? null,
          coverage_file: await detectCoverageFile(cwd).catch(() => null),
        },
      },
    }
  } catch { /* detección best-effort */ }
  await writePlan(cwd, doc)
  return { observations, proposal, doc }
}

function printProfileSection(profileSection) {
  const pending = profileSection?.pending ?? []
  const errors = profileSection?.errors ?? []
  const stale = profileSection?.stale ?? []
  if (pending.length === 0 && errors.length === 0 && stale.length === 0) return
  console.log(chalk.yellow('  Perfil (propuestas de agentes):'))
  for (const p of pending) console.log(chalk.yellow(`    - ${p.field} (${p.ticket}): ${p.reason}`))
  for (const s of stale) console.log(chalk.gray(`    - propuesta stale (no aplicable): ${s}`))
  for (const e of errors) console.log(chalk.red(`    - ${e}`))
  console.log()
}

// F7: resumen de detecciones que `setup --check` propone.
function printDetectionSection(sections = {}) {
  const env = sections.environment ?? {}
  const docs = sections.docs ?? {}
  const quality = sections.quality ?? {}
  const impact = sections.impact ?? {}
  if ((docs.files ?? []).length > 0) {
    const missing = Object.keys(docs.missing ?? {}).length
    console.log(chalk.gray(
      `  Docs: ${docs.files.length} detectado(s)${missing > 0 ? `, ${missing} sin contrato` : ', contratos al día'}`
    ))
  }
  if (env.status === 'multiple') {
    console.log(chalk.yellow(`  Entorno: ambiguous (${(env.candidates ?? []).join(', ') || 'varios candidatos'}) — decisión humana.`))
  } else if (env.status === 'single' && Object.keys(env.values ?? {}).length > 0) {
    console.log(chalk.gray(`  Entorno detectado: ${Object.entries(env.values).map(([k, v]) => `${k}=${v}`).join(', ')} (${env.source})`))
  }
  if ((quality.checks ?? []).length > 0) {
    console.log(chalk.gray(`  Quality propuesto: ${quality.checks.map(c => `${c.name}${c.blocking ? ' (blocking)' : ' (advisory)'}`).join(', ')}`))
  }
  const select = impact.select
  const coverage = impact.coverage_file
  if (select || coverage) {
    const selText = select ? `select${select.by_file ? ' by_file' : ''}${select.by_name ? ' by_name' : ''}` : 'sin select'
    console.log(chalk.gray(`  Impact: ${selText}${coverage ? `, coverage_file=${coverage.file}` : ''}`))
  }
}

// ─── --check ────────────────────────────────────────────────────────────────

async function runCheck(cwd, ctx) {
  const classification = await readClassification(cwd, ctx.options)
  const existing = await readPlan(cwd)
  const decisions = existing?.decisions ?? {}
  const proposal = buildProposal(ctx.facts, {
    config: ctx.config,
    classification,
    decisions,
  })
  const { doc } = await writeArtifacts(cwd, existing, {
    facts: ctx.facts,
    config: ctx.config,
    classification,
    decisions,
  })

  printPlan(proposal)
  const caps = await evaluateCaps(cwd, ctx)
  printCapabilities(caps)
  printGraphifyContext(ctx.config)
  if (ctx.mcpInvalid) {
    console.log(chalk.yellow('  ⚠ mcp.config.json existe pero es inválido/incompleto\n'))
  }
  printProfileSection(doc.sections?.profile)
  printDetectionSection(doc.sections)
  const docsMissing = Object.keys(doc.sections?.docs?.missing ?? {}).length
  if (docsMissing > 0) {
    console.log(chalk.gray(
      `  Docs sin contrato: ${docsMissing}; se agregan a project.doc_contracts con: harness setup --apply`
    ))
  }
  try {
    if (!await readProfile(cwd)) {
      console.log(chalk.gray('  Perfil: ausente → se crea con setup --apply (detecciones reales).\n'))
    }
  } catch { /* best-effort */ }

  const drift = setupDrift(ctx.facts, proposal, ctx.config)
  const capProblems = requiredCapabilityProblems(caps)
  const pending = proposal.pending_decisions.filter(
    item => item.required && !hasAcceptedDecision(decisions, item.field)
  )
  const optional = proposal.pending_decisions.filter(
    item => !item.required && !hasAcceptedDecision(decisions, item.field)
  )

  if (drift.length === 0 && pending.length === 0 && capProblems.length === 0) {
    console.log(chalk.green('  ✓ Frontera y capacidades requeridas al día\n'))
    console.log(chalk.gray(`  Plan: ${PLAN_FILE}\n`))
    return
  }

  if (drift.length > 0) {
    console.log(chalk.yellow('  Deriva de frontera:'))
    for (const item of drift) console.log(chalk.yellow(`    - ${item}`))
    console.log()
  }
  if (pending.length > 0) {
    console.log(chalk.yellow('  Decisiones pendientes:'))
    for (const item of pending) {
      console.log(chalk.yellow(`    - ${item.field}: ${item.reason}`))
      if (item.options?.length) console.log(chalk.gray(`      opciones: ${item.options.join(' | ')}`))
    }
    console.log(chalk.gray('    Completá con: harness setup\n'))
  }
  if (optional.length > 0) {
    console.log(chalk.gray('  Propuestas sin decisión:'))
    for (const item of optional) console.log(chalk.gray(`    - ${item.field}: ${item.reason}`))
    console.log()
  }
  if (capProblems.length > 0) {
    console.log(chalk.yellow('  Capacidades requeridas incompletas:'))
    for (const cap of capProblems) console.log(chalk.yellow(`    - ${cap.label}: ${cap.detail}`))
    console.log(chalk.gray('    Completá con: harness setup\n'))
  }
  console.log(chalk.gray(`  Plan: ${PLAN_FILE}\n`))
  process.exitCode = 1
}

// ─── --apply ────────────────────────────────────────────────────────────────

function clone(value) {
  return JSON.parse(JSON.stringify(value ?? {}))
}

function applySharedDecisions(config, decisions) {
  const next = clone(config)
  next.project = next.project ?? {}
  const repo = decisions['project.github_repo']
  if (repo && repo.accepted !== false && typeof repo.value === 'string') {
    next.project.github_repo = repo.value.trim()
  }
  const n8n = decisions['integrations.n8n']
  if (n8n && n8n.accepted !== false && n8n.value && typeof n8n.value === 'object') {
    next.integrations = next.integrations ?? {}
    next.integrations.n8n = { ...(next.integrations.n8n ?? {}), ...n8n.value }
  }
  const deployEnabled = decisions['deploy.enabled']
  if (deployEnabled && deployEnabled.accepted !== false && typeof deployEnabled.value === 'boolean') {
    next.deploy = next.deploy ?? {}
    next.deploy.enabled = deployEnabled.value
  }
  const graphifyEnabled = decisions['graphify.enabled']
  if (graphifyEnabled && graphifyEnabled.accepted !== false && typeof graphifyEnabled.value === 'boolean') {
    next.graphify = next.graphify ?? {}
    next.graphify.enabled = graphifyEnabled.value
  }
  const graphifyContext = decisions['graphify.context']
  if (graphifyContext && graphifyContext.accepted !== false && graphifyContext.value && typeof graphifyContext.value === 'object') {
    next.graphify = next.graphify ?? {}
    next.graphify.context = { ...(next.graphify.context ?? {}), ...graphifyContext.value }
  }
  const mcpServers = decisions['mcp.servers']
  if (mcpServers && mcpServers.accepted !== false && mcpServers.value && typeof mcpServers.value === 'object') {
    next.mcp = { ...(next.mcp ?? {}), servers: structuredClone(mcpServers.value) }
  }
  return next
}

function applyLocalDecisions(local, decisions) {
  const next = clone(local)
  const targets = decisions['deploy.targets']
  if (targets && targets.accepted !== false && Array.isArray(targets.value)) {
    next.deploy = next.deploy ?? {}
    // `enabled` es política del proyecto (shared): la capa local solo aporta
    // los targets de la máquina.
    next.deploy.targets = targets.value
  }
  return next
}

// F7: aplica detecciones inequívocas. Entorno → local; quality/impact → shared.
// No pisa valores explícitos y no aplica lo `ambiguous`.
export async function applyDetectedConfig(cwd, config, local) {
  const nextConfig = clone(config)
  const nextLocal = clone(local)
  const applied = []

  const env = await detectQaEnvironment(cwd).catch(() => null)
  if (env?.status === 'single' && Object.keys(env.values ?? {}).length > 0) {
    nextLocal.qa = nextLocal.qa ?? {}
    nextLocal.qa.environment = { ...(nextLocal.qa.environment ?? {}), ...env.values }
    applied.push('qa.environment.* (local)')
  }

  nextConfig.qa = nextConfig.qa ?? {}
  if ((nextConfig.qa.quality ?? []).length === 0) {
    const quality = await detectQuality(cwd, nextConfig).catch(() => null)
    if ((quality?.checks ?? []).length > 0) {
      nextConfig.qa.quality = quality.checks.map(c => ({
        name: c.name,
        command: c.command,
        blocking: c.blocking === true,
        scope: c.scope ?? 'full',
        phase: c.phase ?? 'final',
      }))
      applied.push(`qa.quality[] (${nextConfig.qa.quality.length})`)
    }
  }

  const runner = await detectRunner({ cwd, config: nextConfig }).catch(() => null)
  const select = detectRunnerSelect(runner?.chosen)
  if (select && !nextConfig.qa.impact?.select) {
    nextConfig.qa.impact = { ...(nextConfig.qa.impact ?? {}), select }
    applied.push('qa.impact.select')
  }
  const coverage = await detectCoverageFile(cwd).catch(() => null)
  if (coverage && !nextConfig.qa.impact?.coverage_file) {
    nextConfig.qa.impact = { ...(nextConfig.qa.impact ?? {}), coverage_file: coverage.file }
    applied.push('qa.impact.coverage_file')
  }

  // Docs propios: agrega contratos faltantes para docs/**; nunca pisa uno
  // declarado ni cambia required/template de los docs base.
  const projectDocs = await detectProjectDocs(cwd, nextConfig.project).catch(() => null)
  const missingDocs = Object.keys(projectDocs?.missing ?? {})
  if (missingDocs.length > 0) {
    nextConfig.project = nextConfig.project ?? {}
    nextConfig.project.doc_contracts = {
      ...(nextConfig.project.doc_contracts ?? {}),
      ...projectDocs.missing,
    }
    applied.push(`project.doc_contracts (${missingDocs.length})`)
  }

  return { config: nextConfig, local: nextLocal, applied }
}

async function runApply(cwd, ctx, options) {
  const classification = await readClassification(cwd, options)
  const existing = await readPlan(cwd)
  const decisions = existing?.decisions ?? {}
  const staleness = planStaleness(existing, ctx.observations, configDigest(ctx.config))
  if (existing && staleness.stale) {
    console.log(chalk.red('\n  ✗ Plan obsoleto:'))
    for (const reason of staleness.reasons) console.log(chalk.red(`    - ${reason}`))
    console.log(chalk.yellow('\n  No se aplicó nada. Re-corré: harness setup --check\n'))
    process.exitCode = 1
    return
  }

  const proposal = buildProposal(ctx.facts, {
    config: ctx.config,
    classification,
    decisions,
  })
  const pending = requiredPending(proposal, decisions)
  if (pending.length > 0) {
    console.log(chalk.red('\n  ✗ Decisiones pendientes:'))
    for (const item of pending) {
      console.log(chalk.red(`    - ${item.field}: ${item.reason}`))
      if (item.options?.length) console.log(chalk.gray(`      opciones: ${item.options.join(' | ')}`))
    }
    console.log(chalk.yellow('\n  No se aplicó nada. Completá con: harness setup\n'))
    process.exitCode = 1
    return
  }

  if (proposal.require_clean_base && (ctx.facts.dirtyFiles?.length ?? 0) > 0 && options.allowDirty !== true) {
    console.log(chalk.red(
      `\n  ✗ Árbol de trabajo sucio (${ctx.facts.dirtyFiles.length} archivo(s)) y require_clean_base=true.`
    ))
    console.log(chalk.gray('    Commitea/stashea el trabajo, o aplica explícitamente con --allow-dirty.\n'))
    process.exitCode = 1
    return
  }

  // Secretos: el plan nunca los escribe. Si la política exige GitHub y falta
  // credencial, se reporta como pendiente después de aplicar lo no secreto.
  let configForApply = applySharedDecisions(ctx.config, decisions)
  let localForApply = applyLocalDecisions(ctx.local, decisions)
  const detected = await applyDetectedConfig(cwd, configForApply, localForApply)
  configForApply = detected.config
  localForApply = detected.local

  // Proyecto nuevo: strict por defecto. Un proyecto con progress/*/qa_matrix.json
  // se considera existente y conserva legacy/warn hasta setup --strict.
  if (await isNewProject(cwd)) {
    applyStrictFlags(configForApply)
    detected.applied.push('strict/required (proyecto nuevo)')
  }

  const result = await applySetupPlan(cwd, proposal, configForApply)
  const localChanged = JSON.stringify(localForApply) !== JSON.stringify(ctx.local ?? {})
  if (localChanged) await saveLocalConfig(localForApply, cwd)
  if (detected.applied.length > 0) {
    console.log(chalk.gray(`    detección aplicada: ${detected.applied.join(', ')}`))
  }
  if (await ensureProfileMaterialized(cwd)) {
    console.log(chalk.gray('    perfil: .harness/project-profile.json (detecciones reales)'))
  }

  const nextConfig = await readJsonIfExists(cwd, 'harness.config.json')
  const afterFacts = await collectSetupFacts(cwd)
  const after = await writeArtifacts(cwd, existing, {
    facts: afterFacts,
    config: nextConfig,
    classification,
    decisions,
  })
  const applied = markApplied(after.doc, nextConfig)
  await writePlan(cwd, applied)

  console.log(chalk.green('\n  ✓ Plan aplicado'))
  console.log(chalk.gray(`    .gitignore: ${result.addedIgnore.length} entrada(s)`))
  console.log(chalk.gray(`    índice: ${result.removedFromIndex.length} archivo(s) fuera (working tree intacto)`))
  console.log(chalk.gray(`    manifest: ${TOOLING_MANIFEST_FILE}`))
  if (result.backups.length > 0) console.log(chalk.gray(`    backup: ${result.backups[0]}`))

  const drift = setupDrift(afterFacts, after.proposal, nextConfig)
  if (drift.length > 0) {
    console.log(chalk.yellow('\n  Quedó deriva sin aplicar:'))
    for (const item of drift) console.log(chalk.yellow(`    - ${item}`))
    console.log(chalk.gray('    Revisá con: harness setup\n'))
  }

  const caps = await evaluateCaps(cwd, { ...ctx, config: nextConfig, facts: afterFacts })
  const capProblems = requiredCapabilityProblems(caps)
  if (capProblems.length > 0) {
    console.log(chalk.yellow('\n  Capacidades pendientes (requieren setup interactivo):'))
    for (const cap of capProblems) console.log(chalk.yellow(`    - ${cap.label}: ${cap.detail}`))
    console.log(chalk.gray('    Completá con: harness setup\n'))
  }
  if (drift.length > 0 || capProblems.length > 0) process.exitCode = 1
  else console.log(chalk.gray('\n  Siguiente: harness doctor --check y harness start <TICKET-ID>\n'))
}

// ─── Asistente interactivo ──────────────────────────────────────────────────

async function askBoundaryDecisions(planDoc, facts, config, classification) {
  let decisions = planDoc.decisions ?? {}
  let proposal = buildProposal(facts, { config, classification, decisions })
  const required = proposal.pending_decisions.filter(
    item => item.required && !hasAcceptedDecision(decisions, item.field)
  )
  for (const item of required) {
    if (item.field === 'project.base_branch') {
      let value
      if (item.options?.length > 0) {
        const answers = await promptList(
          'project.base_branch',
          `base_branch: ${item.reason}`,
          item.options.map(option => ({
            name: option === item.current
              ? `Mantener ${option} (declarado)`
              : `Adoptar ${option}`,
            value: option,
          }))
        )
        value = answers
      } else {
        value = await promptInput(
          'project.base_branch',
          'Rama base del proyecto:',
          item.proposed ?? 'main',
          v => v.trim().length > 0 || 'Requerido'
        )
      }
      planDoc = setDecision(planDoc, item.field, value)
    } else if (item.field === 'project.branch_source') {
      const value = await promptList(
        'project.branch_source',
        'Estrategia de creación de rama:',
        (item.options ?? ['origin', 'local']).map(option => ({
          name: option === 'origin'
            ? 'origin — crear desde origin/<base> fresco'
            : 'local — usar la base local (incluye commits no pusheados)',
          value: option,
        }))
      )
      planDoc = setDecision(planDoc, item.field, value)
    }
    decisions = planDoc.decisions ?? {}
    proposal = buildProposal(facts, { config, classification, decisions })
  }

  const optional = proposal.pending_decisions.filter(
    item => !item.required && !hasAcceptedDecision(decisions, item.field)
  )
  for (const item of optional) {
    if (item.field === 'project.source_paths' && item.options?.length) {
      const add = await promptConfirm(
        `source_paths: ${item.reason}. ¿Agregar ${item.options.join(', ')}?`,
        true
      )
      if (add) {
        planDoc = setDecision(planDoc, item.field, item.proposed)
        decisions = planDoc.decisions ?? {}
        proposal = buildProposal(facts, { config, classification, decisions })
      }
    }
  }
  return { planDoc, proposal }
}

async function promptConfirm(message, defaultValue = false) {
  const { default: inquirer } = await import('inquirer')
  const { value } = await inquirer.prompt([{
    type: 'confirm', name: 'value', message, default: defaultValue,
  }])
  return value
}

async function promptInput(name, message, defaultValue = '', validate = null) {
  const { default: inquirer } = await import('inquirer')
  const answers = await inquirer.prompt([{
    type: 'input', name, message, default: defaultValue,
    ...(validate ? { validate } : {}),
  }])
  return answers[name]
}

async function promptPassword(name, message, { validate = null, allowEmpty = false } = {}) {
  const { default: inquirer } = await import('inquirer')
  const answers = await inquirer.prompt([{
    type: 'password', name, message, mask: '*',
    ...(validate ? { validate } : {
      validate: v => allowEmpty || v.length > 0 || 'Requerido',
    }),
  }])
  return answers[name]
}

async function promptList(name, message, choices) {
  const { default: inquirer } = await import('inquirer')
  const answers = await inquirer.prompt([{
    type: 'list', name, message, choices,
  }])
  return answers[name]
}

async function wizardJira(mcp) {
  const current = mcp.jira
  if (current) {
    console.log(chalk.gray(
      `  Jira actual: ${current.base_url} · ${current.email} · token ${current.token ? 'configurado' : 'ausente'}`
    ))
    const change = await promptConfirm('¿Cambiar credenciales de Jira?', false)
    if (!change) return null
  }
  const base_url = await promptInput(
    'base_url', 'Jira base URL:', current?.base_url ?? '',
    v => /^https?:\/\//.test(v.trim()) || 'URL http(s) válida'
  )
  const email = await promptInput(
    'email', 'Jira email:', current?.email ?? '',
    v => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.trim()) || 'Email válido'
  )
  const token = await promptPassword(
    'token', 'Jira API token (Enter = mantener):',
    { allowEmpty: Boolean(current?.token) }
  )
  return {
    jira: {
      base_url: base_url.trim(),
      email: email.trim(),
      token: token || current?.token,
    },
  }
}

async function wizardGitHub(config, mcp) {
  const currentRepo = String(config.project?.github_repo ?? '').trim()
  const repoAnswer = await promptInput(
    'repo', 'GitHub repo (owner/repo, vacío = omitir):', currentRepo
  )
  let repo = repoAnswer.trim()
  if (!repo && currentRepo) {
    const remove = await promptConfirm(`¿Quitar project.github_repo="${currentRepo}"?`, false)
    if (!remove) repo = currentRepo
  }
  if (!repo) return { repo: '', github: null, mergePolicy: null }

  const current = mcp.github ?? {}
  const hasToken = Boolean(current.token)
  const hasSsh = Boolean(current.ssh_key_path)
  let github = { ...current }
  if (hasToken || hasSsh) {
    console.log(chalk.gray(
      `  GitHub auth actual: ${hasToken ? 'token' : `ssh ${current.ssh_key_path}`}`
    ))
  }
  const choices = [
    ...(hasToken || hasSsh ? [{ name: 'Mantener credencial actual', value: 'keep' }] : []),
    { name: 'Token PAT', value: 'token' },
    { name: 'SSH key', value: 'ssh' },
    ...(hasToken || hasSsh ? [{ name: 'Quitar credencial', value: 'remove' }] : []),
  ]
  const method = await promptList('method', 'Autenticación de GitHub:', choices)
  if (method === 'token') {
    const token = await promptPassword('token', 'GitHub PAT:')
    github = { token: token.trim() }
  } else if (method === 'ssh') {
    const sshPath = await promptInput(
      'ssh', 'SSH key path:', current.ssh_key_path ?? '~/.ssh/id_rsa'
    )
    github = { ssh_key_path: sshPath.trim() }
  } else if (method === 'remove') {
    github = {}
  }

  let mergePolicy = null
  if (config.project?.merge_policy !== 'pr') {
    const requirePr = await promptConfirm(
      '¿Exigir PR para los merges (merge_policy=pr)?', true
    )
    if (requirePr) mergePolicy = 'pr'
  }
  return { repo, github, mergePolicy }
}

async function wizardN8n(config, mcp) {
  const current = config.integrations?.n8n ?? {}
  const enabled = await promptConfirm(
    `¿Habilitar n8n? (actual: ${current.enabled ? 'sí' : 'no'})`,
    Boolean(current.enabled)
  )
  if (!enabled) {
    return { n8n: { enabled: false, workflows: [] }, mcpN8n: null }
  }
  const existing = mcp.n8n ?? {}
  const url = await promptInput('url', 'URL de n8n:', existing.url ?? '')
  const apiKey = await promptPassword(
    'apiKey', 'API key n8n (Enter = mantener):',
    { allowEmpty: Boolean(existing.api_key) }
  )
  const workflows = await promptInput(
    'workflows', 'IDs de workflows (coma):', (current.workflows ?? []).join(',')
  )
  return {
    n8n: {
      enabled: true,
      workflows: workflows.split(',').map(s => s.trim()).filter(Boolean),
    },
    mcpN8n: {
      url: url.trim(),
      api_key: apiKey || existing.api_key,
    },
  }
}

async function wizardDeploy(config, local, mcp, cwd) {
  const { promptTarget } = await import('./deploy-config.js')
  const sharedTargets = config.deploy?.targets ?? []
  const localTargets = local.deploy?.targets ?? []
  const currentTargets = localTargets.length ? localTargets : sharedTargets
  console.log(chalk.cyan('\n  Deploy:'))
  if (currentTargets.length === 0) console.log(chalk.gray('    sin targets'))
  for (const t of currentTargets) {
    console.log(chalk.gray(`    - ${t.name} [${t.adapter}]${t.host ? ` ${t.user}@${t.host}:${t.path}` : ''}`))
  }
  const action = await promptList('deployAction', 'Deploy:', [
    { name: 'Agregar target', value: 'add' },
    { name: 'Mantener', value: 'keep' },
  ])
  if (action === 'keep') return null

  const harnessView = {
    ...config,
    deploy: { ...(config.deploy ?? {}), targets: currentTargets },
  }
  const target = await promptTarget(mcp, harnessView, cwd, {}, { persistSecrets: false })
  if (currentTargets.some(t => t.name === target.name)) {
    throw new Error(`Ya existe un target "${target.name}"`)
  }
  const nextTargets = [...currentTargets, target]
  return {
    targets: nextTargets,
    enabled: true,
    integrations: harnessView.integrations ?? null,
  }
}

export async function wizardGraphify(config) {
  const current = config.graphify ?? {}
  const context = current.context ?? {}
  const enabled = await promptConfirm(
    `¿Habilitar Graphify? (actual: ${current.enabled ? 'sí' : 'no'})`,
    current.enabled === true
  )
  if (!enabled) {
    return { enabled: false, context: current.context ?? {} }
  }
  const window = await promptInput(
    'contextWindow',
    'Ventana de contexto del modelo (tokens):',
    String(context.context_window_tokens ?? 250000),
    value => (Number.isInteger(Number(value)) && Number(value) > 0) || 'Número entero positivo'
  )
  const fraction = await promptList('contextFraction', 'Presupuesto de contexto inline:', [
    { name: '15% (recomendado)', value: 0.15 },
    { name: '20%', value: 0.20 },
  ])
  const maxItems = await promptInput(
    'maxItems',
    'Máximo de artefactos lógicos inline:',
    String(context.max_items ?? 12),
    value => (Number.isInteger(Number(value)) && Number(value) > 0) || 'Número entero positivo'
  )
  return {
    enabled: true,
    context: {
      ...context,
      context_window_tokens: Number(window),
      max_context_fraction: Number(fraction),
      max_items: Number(maxItems),
    },
  }
}

async function assertMcpWritable(cwd) {
  if (await isTracked(cwd, 'mcp.config.json')) {
    throw new Error(
      'mcp.config.json está trackeado en Git. Corre primero: harness setup --apply ' +
      '(lo saca del índice sin borrar el archivo) y luego rota los secretos.'
    )
  }
}

async function runInteractive(cwd, ctx) {
  const classification = await readClassification(cwd, ctx.options)
  const existing = await readPlan(cwd)
  let planDoc = existing ?? { version: 1, decisions: {} }
  const decisions = planDoc.decisions ?? {}

  if (process.stdin.isTTY !== true) {
    console.log(chalk.yellow(
      '\n  Sin TTY: no se abren prompts. Usa --check para diagnóstico o --apply para un plan ya decidido.\n'
    ))
    return
  }

  let proposal = buildProposal(ctx.facts, { config: ctx.config, classification, decisions })
  printPlan(proposal)
  const caps = await evaluateCaps(cwd, ctx)
  printCapabilities(caps)
  printGraphifyContext(ctx.config)
  if (ctx.mcpInvalid) {
    console.log(chalk.yellow('  ⚠ mcp.config.json existe pero es inválido/incompleto\n'))
  }

  const drift = setupDrift(ctx.facts, proposal, ctx.config)
  const boundaryNeeds = drift.length > 0 ||
    proposal.pending_decisions.some(item => item.required)

  let savedConfig = clone(ctx.config)
  let savedLocal = clone(ctx.local)
  let savedMcp = clone(ctx.mcp)
  savedConfig.project = savedConfig.project ?? {}
  let nextConfig = clone(savedConfig)
  let nextLocal = clone(savedLocal)
  let nextMcp = clone(savedMcp)
  let nextEnvUpdates = {}
  savedLocal = savedLocal ?? {}
  savedMcp = savedMcp ?? {}

  const DONE = '__done__'

  // Guarda de inmediato la sección que el usuario acaba de confirmar en su
  // wizard (con backup, plan y artefactos), en vez de diferir todo al final.
  const persistSection = async ({ applyBoundary = false, planBefore = planDoc } = {}) => {
    const sharedChanged = JSON.stringify(nextConfig) !== JSON.stringify(savedConfig)
    const localChanged = JSON.stringify(nextLocal) !== JSON.stringify(savedLocal)
    const mcpChanged = JSON.stringify(nextMcp) !== JSON.stringify(savedMcp)
    const envChanged = Object.keys(nextEnvUpdates).length > 0
    if (!sharedChanged && !localChanged && !mcpChanged && !envChanged && !applyBoundary) return false

    console.log(chalk.cyan('\n── Resumen de cambios de la sección ────────────────\n'))
    if (applyBoundary) console.log('  harness.config.json       frontera source/no-source')
    if (sharedChanged) console.log(`  harness.config.json       ${sharedKeysSummary(savedConfig, nextConfig)}`)
    if (localChanged) console.log(`  harness.config.local.json ${localKeysSummary(savedLocal, nextLocal)}`)
    if (mcpChanged) console.log(`  mcp.config.json           ${secretKeysSummary(savedMcp, nextMcp)}`)
    if (envChanged) console.log(`  .env                      ${Object.keys(nextEnvUpdates).join(', ')}`)
    console.log()

    const confirm = await promptConfirm('¿Guardar estos cambios ahora?', true)
    if (!confirm) {
      nextConfig = clone(savedConfig)
      nextLocal = clone(savedLocal)
      nextMcp = clone(savedMcp)
      nextEnvUpdates = {}
      planDoc = planBefore
      console.log(chalk.gray('\n  Cambios descartados.\n'))
      return false
    }

    const agentsChanged = JSON.stringify(savedConfig?.agents ?? {}) !== JSON.stringify(nextConfig?.agents ?? {})
    const stamp = backupStamp()
    const backups = await backupFiles(cwd, [
      'harness.config.json',
      'harness.config.local.json',
      'mcp.config.json',
      '.gitignore',
      '.env',
    ], stamp)

    try {
      if (envChanged) await upsertEnvFile(cwd, nextEnvUpdates)
      if (applyBoundary) {
        const boundaryPlan = buildProposal(ctx.facts, {
          config: nextConfig,
          classification,
          decisions: planDoc.decisions ?? {},
        })
        await applySetupPlan(cwd, boundaryPlan, nextConfig)
      } else if (sharedChanged) {
        await saveHarnessConfig(nextConfig, cwd)
      }
      if (localChanged) await saveLocalConfig(nextLocal, cwd)
      if (mcpChanged) {
        await assertMcpWritable(cwd)
        await saveMcpConfig(nextMcp, cwd)
      }
      if (await ensureProfileMaterialized(cwd)) {
        console.log(chalk.gray('    perfil: .harness/project-profile.json (detecciones reales)'))
      }

      const afterConfig = await readJsonIfExists(cwd, 'harness.config.json') ?? clone(nextConfig)
      const afterLocal = await readJsonIfExists(cwd, 'harness.config.local.json') ?? {}
      const afterMcp = await readJsonIfExists(cwd, 'mcp.config.json') ?? clone(nextMcp)
      const afterFacts = await collectSetupFacts(cwd)
      const after = await writeArtifacts(cwd, planDoc, {
        facts: afterFacts,
        config: afterConfig,
        classification,
        decisions: planDoc.decisions ?? {},
      })
      const applied = markApplied(after.doc, afterConfig)
      await writePlan(cwd, applied)

      if (agentsChanged) {
        try {
          const { ensureToolingAfterCheckout } = await import('../scaffold/toolingLifecycle.js')
          await ensureToolingAfterCheckout(cwd, { force: true })
          console.log(chalk.gray('    wrappers/prompts de agentes regenerados'))
        } catch (err) {
          console.log(chalk.yellow(`    ⚠ No se pudieron regenerar wrappers: ${err.message}. Corré: harness regenerate-agents`))
        }
      }

      savedConfig = clone(afterConfig)
      savedConfig.project = savedConfig.project ?? {}
      savedLocal = clone(afterLocal)
      savedMcp = clone(afterMcp)
      nextConfig = clone(savedConfig)
      nextLocal = clone(savedLocal)
      nextMcp = clone(savedMcp)
      nextEnvUpdates = {}
      planDoc = applied
      ctx.facts = afterFacts
      ctx.config = savedConfig
      ctx.local = savedLocal
      ctx.mcp = savedMcp

      console.log(chalk.green('\n  ✓ Cambios guardados'))
      if (backups.length > 0) console.log(chalk.gray(`    backup: ${backups[0].dest}`))
      console.log(chalk.gray(`    plan:   ${PLAN_FILE}\n`))
      return true
    } catch (err) {
      await restoreBackups(cwd, backups)
      nextConfig = clone(savedConfig)
      nextLocal = clone(savedLocal)
      nextMcp = clone(savedMcp)
      nextEnvUpdates = {}
      planDoc = planBefore
      throw err
    }
  }

  // Menú por lista (no checkbox): cada opción ejecuta su wizard y guarda al
  // confirmar esa misma sección; luego vuelve al menú hasta elegir "Listo".
  for (;;) {
    const configuredMcpCount = Object.keys(savedConfig?.mcp?.servers ?? {}).length
    const sections = [
      {
        name: `Frontera source/no-source${boundaryNeeds ? ' (requiere atención)' : ''}`,
        value: 'boundary',
      },
      { name: `Jira${caps.find(c => c.id === 'jira')?.status === 'ready' ? ' (configurado)' : ''}`, value: 'jira' },
      { name: `GitHub${caps.find(c => c.id === 'github')?.status === 'ready' ? ' (configurado)' : ''}`, value: 'github' },
      { name: `Deploy${caps.find(c => c.id === 'deploy')?.status === 'ready' ? ' (configurado)' : ''}`, value: 'deploy' },
      { name: `n8n${caps.find(c => c.id === 'n8n')?.status === 'ready' ? ' (configurado)' : ''}`, value: 'n8n' },
      { name: `Servidores MCP${configuredMcpCount ? ` (${configuredMcpCount} configurado(s))` : ''}`, value: 'mcp_servers' },
      { name: 'Credenciales / APIs (mcp.config.json: Jira, GitHub, otras)', value: 'secrets' },
      { name: 'Graphify / presupuesto de contexto', value: 'graphify' },
    ]
    const action = await promptList('setup_section', '¿Qué querés completar o cambiar?', [
      ...sections.map(section => ({ name: section.name, value: section.value })),
      { name: 'Listo', value: DONE },
    ])
    if (action === DONE) break
    const planBefore = planDoc

    if (action === 'boundary') {
      const result = await askBoundaryDecisions(planDoc, ctx.facts, nextConfig, classification)
      planDoc = result.planDoc
      proposal = result.proposal
      const applyBoundary = await promptConfirm('¿Aplicar la frontera source/no-source?', true)
      await persistSection({ applyBoundary, planBefore })
      continue
    }

    if (action === 'jira') {
      const patch = await wizardJira(nextMcp)
      if (patch) {
        Object.assign(nextMcp, patch)
        await persistSection({ planBefore })
      }
      continue
    }

    if (action === 'github') {
      const result = await wizardGitHub(nextConfig, nextMcp)
      if (result) {
        nextConfig.project.github_repo = result.repo
        if (result.github !== null) nextMcp.github = result.github
        if (result.mergePolicy) nextConfig.project.merge_policy = result.mergePolicy
        if (!result.repo && nextConfig.project.merge_policy === 'pr') {
          nextConfig.project.merge_policy = 'local'
          console.log(chalk.yellow('  merge_policy pasa a local: no hay repo de GitHub.\n'))
        }
        // Trazabilidad: la decisión no secreta queda en el plan.
        planDoc = setDecision(planDoc, 'project.github_repo', nextConfig.project.github_repo)
        if (nextConfig.project.merge_policy) {
          planDoc = setDecision(planDoc, 'project.merge_policy', nextConfig.project.merge_policy)
        }
        await persistSection({ planBefore })
      }
      continue
    }

    if (action === 'deploy') {
      const result = await wizardDeploy(nextConfig, nextLocal, nextMcp, cwd)
      if (result) {
        nextLocal.deploy = { ...(nextLocal.deploy ?? {}), targets: result.targets }
        nextConfig.deploy = { ...(nextConfig.deploy ?? {}), enabled: result.enabled }
        if (result.integrations?.n8n) {
          nextConfig.integrations = { ...(nextConfig.integrations ?? {}), n8n: result.integrations.n8n }
        }
        planDoc = setDecision(planDoc, 'deploy.targets', result.targets)
        planDoc = setDecision(planDoc, 'deploy.enabled', result.enabled)
        await persistSection({ planBefore })
      }
      continue
    }

    if (action === 'n8n') {
      const result = await wizardN8n(nextConfig, nextMcp)
      nextConfig.integrations = {
        ...(nextConfig.integrations ?? {}),
        n8n: result.n8n,
      }
      if (result.mcpN8n) nextMcp.n8n = result.mcpN8n
      planDoc = setDecision(planDoc, 'integrations.n8n', result.n8n)
      await persistSection({ planBefore })
      continue
    }

    if (action === 'mcp_servers') {
      const result = await wizardMcpServers(nextConfig, nextMcp, { askFirst: false, cwd })
      nextConfig = result.config
      nextMcp = result.mcp
      if (result.envUpdates && Object.keys(result.envUpdates).length > 0) {
        nextEnvUpdates = { ...nextEnvUpdates, ...result.envUpdates }
      }
      if (result.changed) {
        planDoc = setDecision(planDoc, 'mcp.servers', nextConfig.mcp?.servers ?? {})
        await persistSection({ planBefore })
      }
      continue
    }

    if (action === 'secrets') {
      const result = await wizardMcpSecrets(nextMcp, { askFirst: false })
      nextMcp = result.mcp
      if (result.changed) await persistSection({ planBefore })
      continue
    }

    if (action === 'graphify') {
      const result = await wizardGraphify(nextConfig)
      nextConfig.graphify = {
        ...(nextConfig.graphify ?? {}),
        enabled: result.enabled,
        context: result.context,
      }
      planDoc = setDecision(planDoc, 'graphify.enabled', result.enabled)
      if (result.context) planDoc = setDecision(planDoc, 'graphify.context', result.context)
      await persistSection({ planBefore })
      continue
    }
  }

  console.log(chalk.gray('\n  Listo. Los cambios confirmados ya quedaron guardados.\n'))
}

function changedTopKeys(before = {}, after = {}) {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])
  return [...keys].filter(key => JSON.stringify(before?.[key]) !== JSON.stringify(after?.[key]))
}

function sharedKeysSummary(before, after) {
  const project = changedTopKeys(before.project, after.project).map(k => `project.${k}`)
  const other = changedTopKeys(
    { ...before, project: undefined },
    { ...after, project: undefined }
  )
  return [...project, ...other].join(', ') || 'cambios'
}

function localKeysSummary(before, after) {
  return changedTopKeys(before ?? {}, after ?? {}).join(', ') || 'cambios'
}

function secretKeysSummary(before, after) {
  const tops = changedTopKeys(before ?? {}, after ?? {})
  return tops.map(key => `${key}.*`).join(', ') || 'credenciales'
}

// ─── Strict mode ────────────────────────────────────────────────────────────

export function applyStrictFlags(config = {}) {
  config.qa = { ...(config.qa ?? {}), acceptance_contract: 'strict' }
  config.core = { ...(config.core ?? {}), review: 'required' }
  config.project = { ...(config.project ?? {}), doc_review: 'required' }
  return config
}

async function isNewProject(cwd) {
  if (!await pathExists(join(cwd, 'progress'))) return true
  const entries = await fsExtra.readdir(join(cwd, 'progress'), { withFileTypes: true }).catch(() => [])
  const dirs = entries.filter(entry => entry.isDirectory())
  if (dirs.length === 0) return true
  for (const entry of dirs) {
    if (await pathExists(join(cwd, 'progress', entry.name, 'qa_matrix.json'))) return false
  }
  return true
}

async function runStrictCheck(cwd, ctx) {
  const { detectPending } = await import('../migrations/registry.js')
  const pending = await detectPending(cwd)
  const project = ctx.config?.project ?? {}
  console.log(chalk.cyan('\n── Setup strict (check) ──\n'))
  console.log(`  qa.acceptance_contract: ${ctx.config?.qa?.acceptance_contract ?? 'legacy'}`)
  console.log(`  core.review:            ${ctx.config?.core?.review ?? 'warn'}`)
  console.log(`  project.doc_review:     ${project.doc_review ?? 'warn'}`)
  console.log(`  migraciones pendientes: ${pending.length ? pending.join(', ') : 'ninguna'}`)
  console.log(chalk.gray('\n  Aplicá con: harness setup --apply --strict\n'))
}

async function runStrictApply(cwd, ctx) {
  const { detectPending, applyPending } = await import('../migrations/registry.js')
  const pending = await detectPending(cwd)
  if (pending.length > 0) {
    console.log(chalk.cyan(`\n  Aplicando migraciones: ${pending.join(', ')}\n`))
    const results = await applyPending(cwd)
    for (const result of results) {
      console.log(chalk.gray(`    ${result.id}: ${result.verified ? 'ok' : 'no verificó'}`))
      if (!result.verified) {
        console.log(chalk.red('\n  La migración no verificó; strict no se activa.\n'))
        process.exitCode = 1
        return
      }
    }
  }

  const config = await readJsonIfExists(cwd, 'harness.config.json') ?? {}
  applyStrictFlags(config)
  await saveHarnessConfig(config, cwd)
  const { ensureToolingAfterCheckout } = await import('../scaffold/toolingLifecycle.js')
  await ensureToolingAfterCheckout(cwd, { force: true }).catch(() => {})
  console.log(chalk.green('\n  ✓ Strict activado: qa.acceptance_contract=strict, core.review=required, project.doc_review=required'))
  console.log(chalk.gray('    Agentes regenerados. Verificá con: harness doctor\n'))
}

// ─── Entry point ────────────────────────────────────────────────────────────

export async function setupCommand(options = {}) {
  const cwd = process.cwd()
  try {
    const ctx = await loadContext(cwd)
    ctx.options = options

    if (options.strict === true) {
      if (options.check) return await runStrictCheck(cwd, ctx)
      if (options.apply === true || options.yes === true) return await runStrictApply(cwd, ctx)
      console.log(chalk.yellow('  Usa --check --strict para ver el plan o --apply --strict para aplicar.\n'))
      return
    }

    if (options.check) return await runCheck(cwd, ctx)
    if (options.apply === true || options.yes === true) {
      return await runApply(cwd, ctx, options)
    }
    if (options.nonInteractive) {
      console.log(chalk.yellow('  Modo no interactivo sin --apply/--check: no se escribió nada.\n'))
      return
    }
    return await runInteractive(cwd, ctx)
  } catch (err) {
    console.log(chalk.red(`\n✗ harness setup falló: ${err.message}\n`))
    process.exit(1)
  }
}
