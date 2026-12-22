import chalk from 'chalk'
import fsExtra from 'fs-extra'
import { join } from 'path'
import { loadConfig } from '../config/loader.js'
import { getAgentRoles } from '../scaffold/agentRoles.js'
import { getBaseTemplates } from '../scaffold/templates.js'
import { generateAgentWrappers, generateAgentPrompts, generateSessionCommands, findRetiredSessionCommands } from '../scaffold/generator.js'
import { checkAgentPrompts, backupAgentArtifacts } from '../scaffold/agentArtifacts.js'
import { loadPromptOverrides } from '../scaffold/promptOverrides.js'
import { ensureWatchdogArtifacts, checkWatchdogArtifacts } from '../scaffold/watchdogArtifacts.js'
import { migrateLegacyPromptOverrides } from '../scaffold/promptMigration.js'
import { writeToolingManifest, readToolingManifest, TOOLING_MANIFEST_VERSION, TOOLING_GENERATED_PATHS } from '../project/tooling.js'

export async function regenerateAgentsCommand(options = {}) {
  const cwd = process.cwd()
  try {
    let { harness } = await loadConfig(cwd)
    const migration = await migrateLegacyPromptOverrides(cwd, harness, { write: options.check !== true })
    if (migration.blocked) {
      console.log(chalk.yellow(
        `  ⚠ ${migration.ambiguous.length} prompt(s) legacy ambiguos: no se migraron ni se duplicó la base.`
      ))
      for (const item of migration.ambiguous) {
        console.log(chalk.yellow(`    - ${item.role}: ${item.reason}`))
      }
      console.log(chalk.gray('    Conserva el archivo legacy y quita de la copia el bloque de la base; luego re-corre.'))
      if (options.check === true) process.exitCode = 1
    } else if ((migration.migrated || migration.config_migrated) && options.check !== true) {
      harness = (await loadConfig(cwd)).harness
      if (migration.files.length > 0) {
        console.log(chalk.gray(
          `  [agents] overrides legacy migrados a source: ${migration.files.length} archivo(s)`
        ))
      } else {
        console.log(chalk.gray(
          '  [agents] prompt_overrides legacy normalizado al formato versionado'
        ))
      }
    } else if ((migration.migrated || migration.config_pending) && options.check === true) {
      const detail = migration.files.length > 0
        ? `${migration.files.length} archivo(s)`
        : 'config legacy (prompt_overrides en formato array)'
      console.log(chalk.yellow(
        `  ⚠ overrides legacy migrables: ${detail}. Corre: harness regenerate-agents`
      ))
      process.exitCode = 1
    }
    for (const item of migration.missing ?? []) {
      console.log(chalk.gray(`  ○ override legacy sin archivo: ${item.role} (${item.reason})`))
    }
    const overrides = await loadPromptOverrides(cwd, harness.project?.prompt_overrides)
    const roles = getAgentRoles({
      contextDocs: harness.project?.context_docs,
      contextDocsByRole: harness.project?.context_docs_by_role,
      docMaintenance: harness.project?.doc_maintenance,
        docContracts: harness.project?.doc_contracts,
      promptOverrides: overrides,
    })

    if (options.check === true) {
      const manifest = await readToolingManifest(cwd)
      const result = await checkAgentPrompts(cwd, {
        contextDocs: harness.project?.context_docs,
        contextDocsByRole: harness.project?.context_docs_by_role,
        docMaintenance: harness.project?.doc_maintenance,
        docContracts: harness.project?.doc_contracts,
        promptOverrides: harness.project?.prompt_overrides,
        manifestHashes: manifest?.hashes ?? {},
      })
      const watchdog = await checkWatchdogArtifacts(cwd)
      const templates = getBaseTemplates(harness.project?.jira_project ?? '')
      const projectDocs = []
      for (const rel of ['AGENTS.md', 'CLAUDE.md']) {
        const current = await fsExtra.readFile(join(cwd, rel), 'utf8').catch(() => '')
        if (current !== templates[rel]) projectDocs.push(rel)
      }
      const retiredCommands = await findRetiredSessionCommands(cwd)
      const manifestProblems = []
      if (!manifest) manifestProblems.push('falta .harness/tooling.json')
      else if (manifest.version !== TOOLING_MANIFEST_VERSION) {
        manifestProblems.push(`versión ${manifest.version} (esperada ${TOOLING_MANIFEST_VERSION})`)
      }
      if (result.missing.length === 0 && result.different.length === 0 &&
        (result.legacy ?? []).length === 0 &&
        watchdog.missing.length === 0 && watchdog.different.length === 0 &&
        projectDocs.length === 0 &&
        retiredCommands.length === 0 &&
        manifestProblems.length === 0) {
        console.log(chalk.green('\n✓ Agent prompts, AGENTS/CLAUDE y watchdog al día\n'))
        return
      }
      for (const item of result.missing) {
        console.log(chalk.yellow(`  ○ falta ${item.file}`))
      }
      for (const item of result.different) {
        console.log(chalk.yellow(
          `  ⚠ ${item.name}.md difiere del generado ` +
          `(disco ${item.actualLength} vs CLI ${item.expectedLength})`
        ))
      }
      for (const item of result.legacy ?? []) {
        console.log(chalk.yellow(
          `  ⚠ ${item.name}.md es un override legacy: no se puede verificar contra el generado. ` +
          'Migralo a prompt_overrides versionado.'
        ))
      }
      for (const item of watchdog.missing) {
        console.log(chalk.yellow(`  ○ falta ${item}`))
      }
      for (const item of watchdog.different) {
        console.log(chalk.yellow(`  ⚠ ${item} difiere del generado`))
      }
      for (const rel of projectDocs) {
        console.log(chalk.yellow(`  ⚠ ${rel} difiere del template generado`))
      }
      for (const item of manifestProblems) {
        console.log(chalk.yellow(`  ⚠ tooling manifest: ${item}`))
      }
      for (const file of retiredCommands) {
        console.log(chalk.yellow(`  ? comando de sesión obsoleto: ${file}`))
      }
      console.log(chalk.gray('\n  Revisa el diff y corre: harness regenerate-agents\n'))
      process.exitCode = 1
      return
    }

    const precheckManifest = await readToolingManifest(cwd).catch(() => null)
    const precheck = await checkAgentPrompts(cwd, {
      contextDocs: harness.project?.context_docs,
      contextDocsByRole: harness.project?.context_docs_by_role,
      docMaintenance: harness.project?.doc_maintenance,
        docContracts: harness.project?.doc_contracts,
      promptOverrides: harness.project?.prompt_overrides,
      manifestHashes: precheckManifest?.hashes ?? {},
    }).catch(() => null)
    const preserveLegacy = precheck
      ? new Set((precheck.legacy ?? []).map(item => item.name))
      : new Set(overrides.legacyRoles)
    // Si la migración quedó bloqueada, no se reescribe ningún prompt detectado:
    // se preserva para revisión y no se pierde la personalización.
    if (migration.blocked) {
      for (const item of migration.detected ?? []) preserveLegacy.add(item.role)
    }
    const backup = await backupAgentArtifacts(cwd)
    if (backup) {
      console.log(chalk.gray(`  [agents] backup en ${backup}`))
    }

    await generateAgentPrompts(cwd, roles, true, { skip: preserveLegacy })
    await generateAgentWrappers(cwd, roles, true)
    await generateSessionCommands(cwd, null, true)
    const templates = getBaseTemplates(harness.project?.jira_project ?? '')
    for (const rel of ['AGENTS.md', 'CLAUDE.md']) {
      await fsExtra.writeFile(join(cwd, rel), templates[rel], 'utf8')
    }
    if (preserveLegacy.size > 0) {
      console.log(chalk.yellow(
        `  ⚠ ${preserveLegacy.size} prompt(s) legacy personalizados preservados: ${[...preserveLegacy].join(', ')}. ` +
        'Migralos a prompt_overrides versionado para poder verificarlos y actualizarlos.'
      ))
    }

    // Guardrails anti git-destructivo (merge: solo añade denies, no toca lo tuyo)
    const { ensureProjectGuardrails } = await import('../scaffold/guardrails.js')
    await ensureProjectGuardrails(cwd)
    await ensureWatchdogArtifacts(cwd)
    const previousManifest = await readToolingManifest(cwd)
    await writeToolingManifest(cwd, [
      ...TOOLING_GENERATED_PATHS,
      ...(previousManifest?.paths ?? []),
    ]).catch(() => {})

    console.log(chalk.green('\n✓ Agent files regenerated\n'))
    console.log(chalk.gray('  .harness/agents/prompts/ — role prompts'))
    console.log(chalk.gray('  .claude/agents/           — Claude Code wrappers'))
    console.log(chalk.gray('  .opencode/agents/         — OpenCode wrappers'))
    console.log(chalk.gray('  .opencode/commands/       — session commands (/harness-*)'))
    console.log(chalk.gray('  .claude/commands/         — session commands (/harness-*)'))
    console.log(chalk.gray('  opencode.json             — bash denies anti git-destructivo'))
    console.log(chalk.gray('  .claude/settings.json     — Bash deny anti git-destructivo'))
    if (backup) console.log(chalk.gray(`  backup: ${backup}`))
    console.log()
  } catch (err) {
    console.log(chalk.red(`\nError: ${err.message}\n`))
    process.exit(1)
  }
}
