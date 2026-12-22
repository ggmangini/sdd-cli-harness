import { loadHarnessConfig } from '../config/loader.js'
import fsExtra from 'fs-extra'
import { join } from 'path'
import { checkProfileHealth } from '../config/profile.js'
import { readGraphifyState } from '../graphify/migrationState.js'
import { detectGraphifyMigration } from '../graphify/generations.js'
import { resolveGraphifyTarget } from '../graphify/target.js'
import { ROLE_CAPABILITIES, effectiveCapabilities } from '../agents/capabilities.js'
import { checkContextDocs, mergeDocContracts } from '../scaffold/docContracts.js'
import { analyzeToken, describeTokenStatus, TOKEN_STATUS } from '../auth/tokenDiagnostics.js'
import { resolveQaEnvironmentMulti } from '../qa/environment.js'
import { normalizeVersionDecisions } from '../project/versioning.js'

// Datos de `doctor --json` para las secciones de Ola 5 (perfil, runner,
// graphify, capabilities, closure). No reemplaza el diagnóstico humano
// completo; expone lo verificable de forma máquina.
export async function buildDoctorJson(cwd = process.cwd()) {
  const warnings = []
  const errors = []
  const data = {}
  let config = null
  const configPath = join(cwd, 'harness.config.json')
  const configPresent = await fsExtra.pathExists(configPath)
  if (!configPresent) {
    errors.push({ code: 'config_missing', message: 'falta harness.config.json (corre harness init)' })
  }
  try {
    config = await loadHarnessConfig(cwd)
  } catch (err) {
    if (configPresent) errors.push({ code: 'config_invalid', message: err.message })
  }

  let mcp = null
  try {
    if (await fsExtra.pathExists(join(cwd, 'mcp.config.json'))) {
      const raw = JSON.parse((await fsExtra.readFile(join(cwd, 'mcp.config.json'), 'utf8')).replace(/^\uFEFF/, ''))
      const { McpConfigSchema } = await import('../config/schema.js')
      const parsed = McpConfigSchema.safeParse(raw)
      if (parsed.success) mcp = parsed.data
    }
  } catch { /* mcp inválido/ausente: no bloquea el diagnóstico */ }
  const qaEnv = resolveQaEnvironmentMulti({ config: config ?? {}, env: process.env })
  const tokenEnv = String(qaEnv.values?.token_env ?? '').trim()
  const jiraToken = analyzeToken(mcp?.jira?.token)
  const qaToken = analyzeToken(tokenEnv ? process.env[tokenEnv] : '')
  data.tokens = {
    jira: { label: 'jira', ...jiraToken },
    qa: { label: tokenEnv || 'qa', env: tokenEnv || null, ...qaToken },
  }
  data.mcp = {
    servers: Object.keys(config?.mcp?.servers ?? {}),
  }
  for (const [name, analysis] of Object.entries(data.tokens)) {
    if (![TOKEN_STATUS.EXPIRED, TOKEN_STATUS.EXPIRING].includes(analysis.status)) continue
    warnings.push({
      code: analysis.status === TOKEN_STATUS.EXPIRED ? 'token_expired' : 'token_expiring',
      message: `${name}: ${describeTokenStatus(analysis)}`,
    })
  }

  const profile = await checkProfileHealth(cwd).catch(() => null)
  data.profile = profile
  if (profile?.ambiguous?.length) warnings.push({ code: 'profile_ambiguous', message: profile.ambiguous.join(', ') })
  if (profile?.stale?.length) warnings.push({ code: 'profile_stale', message: profile.stale.join(', ') })

  const state = await readGraphifyState(cwd)
  const migration = detectGraphifyMigration({ state })
  const target = await resolveGraphifyTarget({ cwd, config: config ?? {}, state })
  data.graphify = {
    ...migration,
    project_id: target.projectId,
    project_source: target.projectSource,
    state_project: target.stateProject,
    state_matches: target.stateMatches,
    generation: target.generation,
    collections: target.collections,
    status: target.status,
  }
  if (migration.needs_reindex) warnings.push({ code: 'needs_reindex', message: migration.reasons.join(', ') })
  if (['project_mismatch', 'generation_missing', 'collection_mismatch', 'not_configured'].includes(target.status)) {
    warnings.push({
      code: target.status,
      message: target.warnings?.[0] ?? target.status,
    })
  }

  if (config) {
    const capabilityErrors = []
    data.capabilities = Object.fromEntries(
      ['qa', 'reviewer', 'implementer', 'programador'].map(role => [role, effectiveCapabilities({ config, role }).grant])
    )
    for (const role of Object.keys(ROLE_CAPABILITIES)) {
      const effective = effectiveCapabilities({ config, role })
      for (const error of effective.errors ?? []) capabilityErrors.push(`${role}: ${error}`)
    }
    data.capability_errors = capabilityErrors
    if (capabilityErrors.length > 0) {
      errors.push({ code: 'agents_capabilities_invalid', message: capabilityErrors.join('; ') })
    }
    const docs = await checkContextDocs(cwd, {
      globalDocs: config?.project?.context_docs,
      byRole: config?.project?.context_docs_by_role,
      maintenance: config?.project?.doc_maintenance,
      contracts: mergeDocContracts(config?.project?.doc_contracts),
    }).catch(() => ({ warnings: [], maintenanceProblems: [] }))
    data.doc_maintenance = {
      warnings: docs.warnings ?? [],
      problems: docs.maintenanceProblems ?? [],
    }
    const { lessonsContractWarnings } = await import('../scaffold/docContracts.js')
    data.lessons_contract_warnings = lessonsContractWarnings(
      config?.project?.doc_contracts ?? {}, config?.project?.doc_maintenance ?? {}
    )
    for (const warning of data.lessons_contract_warnings) {
      warnings.push({ code: 'lesson_contract_incomplete', message: warning })
    }
    for (const problem of data.doc_maintenance.problems) {
      errors.push({ code: 'doc_maintenance_invalid', message: problem })
    }
    data.closure = config.closure ?? null
    try {
      const { readClosureJournal } = await import('../state/closureJournal.js')
      const active = (await import('../state/featureList.js')).getActive
      const ticket = (await active(cwd).catch(() => null))?.jira_id ?? null
      var closureJournal = ticket ? await readClosureJournal(cwd, ticket) : null
      data.closure_journal = closureJournal ? { ticket, phase: closureJournal.phase, error: closureJournal.error ?? null } : null
      if (closureJournal?.phase === 'failed') {
        warnings.push({ code: 'closure_pending', message: `${ticket}: cierre post-merge pendiente (re-corre: harness approve merge ${ticket} --resume-closure)` })
      }
    } catch { /* journal opcional */ }
    const versioning = config.project?.versioning ?? {}
    let activeTicket = null
    let discovery = null
    let review = null
    try {
      const { getActive } = await import('../state/featureList.js')
      activeTicket = (await getActive(cwd).catch(() => null))?.jira_id ?? null
      if (activeTicket) {
        const readJson = async rel => {
          try {
            return JSON.parse(
              (await fsExtra.readFile(join(cwd, rel), 'utf8')).replace(/^\uFEFF/, '')
            )
          } catch {
            return null
          }
        }
        discovery = await readJson(`progress/${activeTicket}/discovery.json`)
        review = await readJson(`progress/${activeTicket}/review.json`)
      }
    } catch { /* doctor no debe romper por discovery/review ausentes */ }
    const versionDecisions = normalizeVersionDecisions({
      ...(discovery ?? {}),
      release: review?.release ?? discovery?.release,
    }, versioning.targets ?? {})
    data.versioning = {
      active_ticket: activeTicket,
      targets: versioning.targets ?? {},
      release: {
        provider: versioning.provider ?? null,
        file: versioning.file ?? null,
        pattern: versioning.pattern ?? null,
      },
      decisions: versionDecisions.decisions,
      issues: versionDecisions.issues,
    }
    for (const issue of versionDecisions.issues) {
      errors.push({ code: 'version_decision_invalid', message: issue })
    }
  } else {
    data.capabilities = null
    data.capability_errors = null
    data.doc_maintenance = null
    data.closure = null
    data.versioning = null
  }
  data.config = { present: configPresent, path: 'harness.config.json' }

  return { data, warnings, errors }
}
