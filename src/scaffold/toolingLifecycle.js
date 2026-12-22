import fsExtra from 'fs-extra'
import { join } from 'path'
import { readToolingManifest, writeToolingManifest, TOOLING_MANIFEST_VERSION, TOOLING_GENERATED_PATHS } from '../project/tooling.js'

const { pathExists } = fsExtra

// ─── Ciclo de vida del tooling generado ─────────────────────────────────────
// El checkout no debe dejar prompts/wrappers de la rama vieja. Si el proyecto
// tiene manifest, se regenera el tooling desde los roles del CLI actual y se
// reescribe el manifest. Sin manifest no se toca nada: la migración es
// explícita (`harness setup` / `harness regenerate-agents`).

export async function toolingNeedsRefresh(cwd = process.cwd()) {
  const manifest = await readToolingManifest(cwd)
  if (!manifest) return { needed: false, reason: 'sin manifest', manifest: null }
  const missing = []
  for (const rel of manifest.paths ?? []) {
    if (!await pathExists(join(cwd, rel))) missing.push(rel)
  }
  const outdated = manifest.version !== TOOLING_MANIFEST_VERSION

  // Contenido viejo (prompts/comandos de una versión anterior del CLI) también
  // exige regenerar, aunque los archivos existan.
  let stale = []
  let contextDocs = undefined
  let harness = null
  try {
    const { loadHarnessConfig } = await import('../config/loader.js')
    harness = await loadHarnessConfig(cwd)
    contextDocs = harness?.project?.context_docs
  } catch { /* sin config: roles default */ }
  try {
    const { getBaseTemplates } = await import('./templates.js')
    const templates = getBaseTemplates(harness?.project?.jira_project ?? '')
    for (const rel of ['AGENTS.md', 'CLAUDE.md']) {
      const file = join(cwd, rel)
      if (!await pathExists(file)) { stale.push(file); continue }
      const current = await fsExtra.readFile(file, 'utf8').catch(() => '')
      if (current !== templates[rel]) stale.push(file)
    }
  } catch { /* plantillas no disponibles */ }
  try {
    const { checkAgentPrompts } = await import('./agentArtifacts.js')
    const drift = await checkAgentPrompts(cwd, {
      contextDocs,
      contextDocsByRole: harness?.project?.context_docs_by_role,
      docMaintenance: harness?.project?.doc_maintenance,
      docContracts: harness?.project?.doc_contracts,
      promptOverrides: harness?.project?.prompt_overrides,
      manifestHashes: manifest?.hashes ?? {},
    })
    stale.push(...drift.missing.map(i => i.file), ...drift.different.map(i => i.file))
  } catch { /* sin prompts: el manifest decide */ }
  try {
    const { checkWatchdogArtifacts } = await import('./watchdogArtifacts.js')
    const drift = await checkWatchdogArtifacts(cwd)
    stale.push(...(drift.missing ?? []), ...(drift.different ?? []))
  } catch { /* sin watchdog: el manifest decide */ }
  try {
    const { getSessionCommands } = await import('./sessionCommands.js')
    const commands = getSessionCommands()
    for (const [name, content] of Object.entries(commands)) {
      for (const dir of ['.opencode/commands', '.claude/commands']) {
        const file = join(cwd, dir, `${name}.md`)
        if (!await pathExists(file)) { stale.push(file); continue }
        const current = await fsExtra.readFile(file, 'utf8').catch(() => '')
        if (current !== content) stale.push(file)
      }
    }
    const { findRetiredSessionCommands } = await import('./generator.js')
    stale.push(...await findRetiredSessionCommands(cwd))
  } catch { /* sin recetas: el manifest decide */ }

  return {
    needed: missing.length > 0 || outdated || stale.length > 0,
    reason: missing.length > 0 ? 'paths faltantes'
      : outdated ? 'versión de manifest vieja'
        : stale.length > 0 ? 'tooling desactualizado' : 'al día',
    missing,
    stale: [...new Set(stale)],
    manifest,
  }
}

export async function ensureToolingAfterCheckout(cwd = process.cwd(), {
  force = false,
  // A-01: un prompt distinto del generado puede ser una personalización
  // legítima. Sin esta bandera explícita, el CLI no lo pisa; solo avisa.
  allowPromptOverwrite = false,
} = {}) {
  const status = await toolingNeedsRefresh(cwd)
  if (!status.manifest) return { skipped: true, reason: status.reason }
  if (!force && !status.needed) return { skipped: true, reason: status.reason, missing: status.missing }

  const { getAgentRoles } = await import('./agentRoles.js')
  const { loadPromptOverrides } = await import('./promptOverrides.js')
  const { generateAgentPrompts, generateAgentWrappers, generateSessionCommands } = await import('./generator.js')
  const { ensureProjectGuardrails } = await import('./guardrails.js')
  const { ensureWatchdogArtifacts } = await import('./watchdogArtifacts.js')

  let contextDocs = undefined
  let harness = null
  try {
    const { loadHarnessConfig } = await import('../config/loader.js')
    harness = await loadHarnessConfig(cwd)
    contextDocs = harness?.project?.context_docs
  } catch { /* sin config: roles default */ }

  const { checkAgentPrompts } = await import('./agentArtifacts.js')
  let promptCheckFailed = false
  const promptDrift = await checkAgentPrompts(cwd, {
    contextDocs,
    contextDocsByRole: harness?.project?.context_docs_by_role,
    docMaintenance: harness?.project?.doc_maintenance,
      docContracts: harness?.project?.doc_contracts,
    promptOverrides: harness?.project?.prompt_overrides,
    manifestHashes: status.manifest?.hashes ?? {},
  }).catch(() => {
    // Fail-safe: si no se puede verificar, no se toca ningún prompt.
    promptCheckFailed = true
    return { missing: [], different: [], legacy: [] }
  })
  const customized = promptDrift.different.filter(item => item.customized)
  const protectedPrompts = allowPromptOverwrite
    ? []
    : customized.map(item => item.file)
  const skipRoles = new Set(
    allowPromptOverwrite ? [] : customized.map(item => item.name)
  )
  const promptOverrides = await loadPromptOverrides(cwd, harness?.project?.prompt_overrides)
    .catch(() => null)
  for (const item of promptDrift.legacy ?? []) skipRoles.add(item.name)

  const roles = getAgentRoles({ contextDocs, contextDocsByRole: harness?.project?.context_docs_by_role, docMaintenance: harness?.project?.doc_maintenance,
      docContracts: harness?.project?.doc_contracts, promptOverrides })
  // Regenerar solo lo que el CLI puede demostrar que escribió. Los prompts
  // personalizados se omiten; los generados viejos (hash del manifest) sí se
  // actualizan aunque haya otros personalizados en la misma corrida.
  if (allowPromptOverwrite || !promptCheckFailed) {
    await generateAgentPrompts(cwd, roles, true, { skip: skipRoles })
  }
  await generateAgentWrappers(cwd, roles, true)
  await generateSessionCommands(cwd, null, true)

  // AGENTS.md/CLAUDE.md también son tooling generado: se reescriben desde el
  // template cuando el tooling necesita refresh o el llamador fuerza.
  try {
    const { getBaseTemplates } = await import('./templates.js')
    const templates = getBaseTemplates(harness?.project?.jira_project ?? '')
    for (const rel of ['AGENTS.md', 'CLAUDE.md']) {
      await fsExtra.writeFile(join(cwd, rel), templates[rel], 'utf8')
    }
  } catch { /* plantillas no disponibles: el manifest seguirá avisando */ }

  await ensureProjectGuardrails(cwd)
  await ensureWatchdogArtifacts(cwd)
  // Los prompts personalizados conservan la huella de la última versión que
  // escribió el CLI; así siguen marcados como personalizados en el próximo
  // chequeo y no se confunden con tooling generado obsoleto.
  const preserveHashes = {}
  const excludeHashes = []
  for (const item of customized) {
    const hash = status.manifest?.hashes?.[item.rel]
    if (hash) preserveHashes[item.rel] = hash
    else excludeHashes.push(item.rel)
  }
  const manifest = await writeToolingManifest(cwd, [
    ...TOOLING_GENERATED_PATHS,
    ...(status.manifest?.paths ?? []),
  ], { preserveHashes, excludeHashes })
  return { regenerated: true, missing: status.missing, manifest, protectedPrompts, promptCheckFailed }
}
