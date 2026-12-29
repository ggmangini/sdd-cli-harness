import fsExtra from 'fs-extra'
const { writeFile, pathExists, ensureDir, readFile, remove } = fsExtra
import { join, dirname } from 'path'
import inquirer from 'inquirer'
import chalk from 'chalk'
import { getBaseTemplates, getGitignoreContent } from './templates.js'
import { getAgentRoles } from './agentRoles.js'
import { claudeToolsForRole, opencodePermissionsForRole, opencodeV2PermissionsForRole } from '../agents/capabilities.js'
import { getSessionCommands, RETIRED_SESSION_COMMANDS } from './sessionCommands.js'

export async function generateScaffold(cwd, options = {}) {
  const { projectKey = '' } = options

  const templates = getBaseTemplates(projectKey)
  const roles = getAgentRoles()

  // Core files
  for (const [relPath, content] of Object.entries(templates)) {
    await writeTemplateFile(join(cwd, relPath), content)
  }

  // Prompt directories
  await ensureDir(join(cwd, '.harness', 'agents', 'prompts'))
  await ensureDir(join(cwd, '.claude', 'agents'))
  await ensureDir(join(cwd, '.opencode', 'agents'))
  await ensureDir(join(cwd, 'specs'))
  await ensureDir(join(cwd, 'docs'))

  await generateAgentPrompts(cwd, roles)
  await generateAgentWrappers(cwd, roles)
  await generateSessionCommands(cwd)

  // Guardrails anti git-destructivo a nivel plataforma (opencode.json +
  // .claude/settings.json). Merge no-destructivo: solo añade denies.
  const { ensureProjectGuardrails } = await import('./guardrails.js')
  await ensureProjectGuardrails(cwd)

  // Watchdog de tools para OpenCode/Claude: límites de shell y telemetría
  // compartida con el runner del CLI.
  const { ensureWatchdogArtifacts } = await import('./watchdogArtifacts.js')
  await ensureWatchdogArtifacts(cwd)

  // docker-compose detection → .harness/ files
  const hasDockerCompose = await pathExists(join(cwd, 'docker-compose.yml')) ||
    await pathExists(join(cwd, 'docker-compose.yaml'))

  if (hasDockerCompose) {
    await ensureDir(join(cwd, '.harness'))
    await writeTemplateFile(join(cwd, '.harness', 'mcp.config.json'), '{\n  "servers": []\n}\n')
    await writeTemplateFile(join(cwd, '.harness', 'index-queue.json'), '[]\n')
  }

  // .gitignore
  await updateGitignore(cwd)

  // Verify no model field in agent files
  await assertNoModelField(cwd, roles)
}

// ─── Write file (ask before overwrite) ───────────────────────────────────────

async function writeTemplateFile(filePath, content) {
  if (await pathExists(filePath)) {
    const { overwrite } = await inquirer.prompt([{
      type: 'confirm',
      name: 'overwrite',
      message: `${filePath.split(/[\\/]/).slice(-2).join('/')} already exists. Overwrite?`,
      default: false,
    }])
    if (!overwrite) return
  }

  await ensureDir(dirname(filePath))
  await writeFile(filePath, content, 'utf8')
}

// ─── Update .gitignore ────────────────────────────────────────────────────────

async function updateGitignore(cwd) {
  const gitignorePath = join(cwd, '.gitignore')
  const entries = getGitignoreContent()

  let existing = ''
  if (await pathExists(gitignorePath)) {
    // readFile ya importado en top-level
    existing = await readFile(gitignorePath, 'utf8')
  }

  const lines = existing.split('\n')
  const toAdd = entries.filter(e => !lines.some(l => l.trim() === e))

  if (toAdd.length > 0) {
    const newContent = existing.trimEnd() + '\n\n# harness-sdd-cli\n' + toAdd.join('\n') + '\n'
    await writeFile(gitignorePath, newContent, 'utf8')
    console.log(chalk.gray(`  Updated .gitignore with ${toAdd.length} harness entries`))
  }
}

// ─── Verify no model field in agent files ─────────────────────────────────────

async function assertNoModelField(cwd, roles) {
  // readFile ya importado en top-level
  for (const roleName of Object.keys(roles)) {
    const opencodeWrapper = join(cwd, '.opencode', 'agents', `${roleName}.md`)
    if (await pathExists(opencodeWrapper)) {
      const content = await readFile(opencodeWrapper, 'utf8')
      if (/^model:/m.test(content)) {
        throw new Error(`Security: model field found in ${roleName}.md wrapper. This violates the no-model-in-agent-files policy.`)
      }
    }
  }
}

// ─── Generate agent wrappers ──────────────────────────────────────────────────

export async function generateAgentWrappers(cwd, roles, force = false) {
  await ensureDir(join(cwd, '.claude', 'agents'))
  await ensureDir(join(cwd, '.opencode', 'agents'))

  // Claude Code wrappers in .claude/agents/
  for (const [roleName, { description, tools }] of Object.entries(roles)) {
    const effectiveTools = claudeToolsForRole(roleName, tools)
    const wrapper = [
      '---',
      `name: ${roleName}`,
      `description: ${description}`,
      `tools: ${effectiveTools.join(', ')}`,
      '---',
      '',
      `@.harness/agents/prompts/${roleName}.md`,
      '',
    ].join('\n')
    const filePath = join(cwd, '.claude', 'agents', `${roleName}.md`)
    force ? await writeForce(filePath, wrapper) : await writeTemplateFile(filePath, wrapper)
  }

  // OpenCode wrappers in .opencode/agents/
  // `bash: ask/allow` se expande a objeto granular con denies anti
  // git-destructivo (last-match-wins: las denies van últimas y se imponen
  // incluso en --auto). `bash: deny` se deja como está (ya lo bloquea todo).
  const { bashFrontmatterLines, rawTestDenyPatterns, GIT_DESTRUCTIVE_BASH_PATTERNS } = await import('./guardrails.js')
  let projectConfig = null
  let extraTestDenies = []
  try {
    projectConfig = JSON.parse(await readFile(join(cwd, 'harness.config.json'), 'utf8'))
    const { qaRunner } = await import('../qa/testCommand.js')
    extraTestDenies = rawTestDenyPatterns(qaRunner(projectConfig).command ?? null)
    // Denegar también la ejecución directa de los checks de la matriz activa
    // (no de todas las matrices históricas: eso inflaba el wrapper a cientos
    // de KB y rompía el parseo de OpenCode). El broker/Gate 2 sigue siendo el
    // ejecutor; esto es solo el guardrail de shell para los roles con Bash.
    try {
      const featureList = JSON.parse(await readFile(join(cwd, 'feature_list.json'), 'utf8'))
      const activeIds = (Array.isArray(featureList) ? featureList : [])
        .filter(item => ['discovering', 'spec_ready', 'in_progress', 'blocked'].includes(item?.status))
        .map(item => String(item?.jira_id ?? item?.id ?? '').trim())
        .filter(Boolean)
      for (const ticketId of activeIds) {
        const matrixPath = join(cwd, 'progress', ticketId, 'qa_matrix.json')
        const raw = await readFile(matrixPath, 'utf8').catch(() => null)
        if (!raw) continue
        const matrix = JSON.parse(raw)
        const tests = [...(matrix.automated_tests ?? []), ...(matrix.manual_tests ?? [])]
        for (const test of tests) {
          const checks = Array.isArray(test?.checks) ? test.checks : [test?.check]
          for (const check of checks) {
            const command = typeof check === 'string' ? check : check?.command
            for (const deny of rawTestDenyPatterns(command)) extraTestDenies.push(deny)
          }
        }
      }
    } catch { /* sin feature_list o matriz ilegible */ }
    extraTestDenies = [...new Set(extraTestDenies)]
      .filter(pattern => pattern && pattern.length <= 500 && !/[\r\n]/.test(pattern))
      .slice(0, 200)
  } catch { /* sin config */ }
  for (const [roleName, { description, mode, permissions: basePermissions }] of Object.entries(roles)) {
    const permissions = opencodePermissionsForRole(roleName, extraTestDenies, projectConfig) ?? basePermissions
    const frontmatter = [
      '---',
      `description: ${description}`,
      `mode: ${mode}`,
      'permission:',
    ]
    for (const [k, v] of Object.entries(permissions)) {
      if (k === 'bash' && v && typeof v === 'object' && !Array.isArray(v)) {
        const bash = { ...v }
        for (const deny of GIT_DESTRUCTIVE_BASH_PATTERNS) bash[deny] = 'deny'
        for (const deny of extraTestDenies) bash[deny] = 'deny'
        frontmatter.push('  bash:')
        for (const [pattern, effect] of Object.entries(bash)) {
          // JSON.stringify escapa comillas/backslashes: sin esto, patrones como
          // node -e "..." generaban YAML inválido y OpenCode descartaba el agente.
          frontmatter.push(`    ${JSON.stringify(pattern)}: ${effect}`)
        }
      } else if (k === 'bash' && (v === 'ask' || v === 'allow')) {
        frontmatter.push(...bashFrontmatterLines(v, extraTestDenies))
      } else {
        frontmatter.push(`  ${k}: ${v}`)
      }
    }
    // OpenCode V2 lee `permissions` (lista ordenada) y descarta el mapa V1
    // `permission`. Se emiten ambos para no romper V1 y aplicar el contrato
    // real en V2, incluido `question: allow|deny`.
    const v2Permissions = opencodeV2PermissionsForRole(roleName, extraTestDenies, projectConfig)
    if (v2Permissions.length > 0) {
      frontmatter.push('permissions:')
      for (const rule of v2Permissions) {
        frontmatter.push(`  - action: ${rule.action}`)
        frontmatter.push(`    resource: ${JSON.stringify(rule.resource)}`)
        frontmatter.push(`    effect: ${rule.effect}`)
      }
    }
    frontmatter.push('---', '', `{file:.harness/agents/prompts/${roleName}.md}`, '')
    const filePath = join(cwd, '.opencode', 'agents', `${roleName}.md`)
    force ? await writeForce(filePath, frontmatter.join('\n')) : await writeTemplateFile(filePath, frontmatter.join('\n'))
  }
}

async function writeForce(filePath, content) {
  await ensureDir(dirname(filePath))
  await writeFile(filePath, content, 'utf8')
}

// ─── Generate session commands ───────────────────────────────────────────────
// Recetas de sesión (.opencode/commands/ + .claude/commands/): loops que
// caminan solos hasta checkpoint humano. Mismo contenido en ambos runners.
export async function generateSessionCommands(cwd, commands, force = false) {
  const cmds = commands ?? getSessionCommands()
  for (const dir of [join(cwd, '.opencode', 'commands'), join(cwd, '.claude', 'commands')]) {
    await ensureDir(dir)
    for (const [name, content] of Object.entries(cmds)) {
      const filePath = join(dir, `${name}.md`)
      force ? await writeForce(filePath, content) : await writeTemplateFile(filePath, content)
    }
  }
  await removeRetiredSessionCommands(cwd)
}

// Firmas anteriores de comandos retirados: un proyecto actualizado debe poder
// limpiar el archivo generado por una versión previa sin tocar personalizados.
const RETIRED_SIGNATURE_ALIASES = Object.freeze({
  'harness-qa-validate': ['validar el contrato de los checks antes de Gate 2'],
})

// Archivos de comandos de sesión retirados que todavía existen con el contenido
// generado anterior. Un archivo con el mismo nombre pero personalizado no se toca.
export async function findRetiredSessionCommands(cwd = process.cwd()) {
  const found = []
  for (const [name, signature] of Object.entries(RETIRED_SESSION_COMMANDS ?? {})) {
    const signatures = [signature, ...(RETIRED_SIGNATURE_ALIASES[name] ?? [])]
    for (const dir of [join(cwd, '.opencode', 'commands'), join(cwd, '.claude', 'commands')]) {
      const file = join(dir, `${name}.md`)
      if (!await pathExists(file)) continue
      const content = await readFile(file, 'utf8').catch(() => '')
      if (signatures.some(item => content.includes(item))) found.push(file)
    }
  }
  return found
}

async function removeRetiredSessionCommands(cwd = process.cwd()) {
  const files = await findRetiredSessionCommands(cwd)
  for (const file of files) await remove(file).catch(() => {})
  return files
}

// ─── Generate agent prompts ───────────────────────────────────────────────────

export async function generateAgentPrompts(cwd, roles, force = false, { skip = new Set() } = {}) {
  await ensureDir(join(cwd, '.harness', 'agents', 'prompts'))
  const skipped = skip instanceof Set ? skip : new Set(skip ?? [])

  for (const [roleName, { prompt }] of Object.entries(roles)) {
    if (skipped.has(roleName)) continue
    const filePath = join(cwd, '.harness', 'agents', 'prompts', `${roleName}.md`)
    force ? await writeForce(filePath, prompt) : await writeTemplateFile(filePath, prompt)
  }
}