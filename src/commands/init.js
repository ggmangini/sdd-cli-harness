import inquirer from 'inquirer'
import chalk from 'chalk'
import ora from 'ora'
import { join } from 'path'
import fsExtra from 'fs-extra'
const { pathExists, ensureDir, writeFile } = fsExtra
import { loadMcpConfig, loadLocalConfig, saveHarnessConfig, saveLocalConfig, saveMcpConfig, loadEffectiveConfig } from '../config/loader.js'
import { wizardMcpSecrets } from '../config/secretsWizard.js'
import { upsertEnvFile } from '../config/envFile.js'
import { wizardMcpServers } from '../mcp/wizard.js'
import { buildDetectedProfile } from '../config/profileDetect.js'
import { writeProfile } from '../config/profile.js'
import { markNeedsReindex } from '../graphify/migrationState.js'
import { initJiraClient, ping, getAllStatuses, createIssue, search, getTicket } from '../jira/client.js'
import { extractAdfText } from '../jira/adf.js'
import { generateScaffold } from '../scaffold/generator.js'
import { wizardMapTransitions } from '../jira/transitions.js'
import { ensureProgressDir, appendHistory } from '../state/progress.js'
import { interviewForNewProject, generateArchitectureDoc, requestArchitectAnalysis, waitForArchitectureApproval } from '../architecture/wizard.js'
import { HARNESS_LABELS } from '../jira/labels.js'
import { installGitHooks } from '../graphify/hooks.js'
import { loadGlobalConfig, saveGlobalConfig } from '../config/global.js'
import { maybePromptSshPassphrase, maybePromptSshPassword } from '../deploy/passphrase.js'
import { DEFAULT_SOURCE_EXCEPTIONS, DEFAULT_NON_SOURCE_PATHS } from '../project/scope.js'
import { writeToolingManifest } from '../project/tooling.js'
import { syncProjectDocContracts } from '../scaffold/docDiscovery.js'
import { detectRemoteDefaultBranch, detectDefaultBranch } from '../git/branches.js'

export async function initCommand(options) {
  const cwd = process.cwd()
  console.log(chalk.cyan('\n🔧 harness init\n'))

  // ── 1. Jira credentials ────────────────────────────────────────────────────
  let mcp = await setupJiraCredentials(cwd)
  initJiraClient(mcp)

  const jiraOk = await ping()
  if (!jiraOk.ok) {
    console.log(chalk.red(`\n✗ Cannot connect to Jira: ${jiraOk.error}\n`))
    console.log(chalk.yellow('Check your credentials in mcp.config.json\n'))
    process.exit(1)
  }
  console.log(chalk.green('  ✓ Jira connected\n'))

  // ── 2. Project key ─────────────────────────────────────────────────────────
  const { projectKey } = await inquirer.prompt([{
    type: 'input', name: 'projectKey',
    message: 'Jira project key (e.g. PROJ):',
    validate: v => v.trim().length > 0 || 'Required',
  }])

  let harness = {
    project: {
      name: projectKey,
      jira_project: projectKey,
      github_repo: '',
      source_paths: [],
      source_exceptions: DEFAULT_SOURCE_EXCEPTIONS,
      non_source_paths: DEFAULT_NON_SOURCE_PATHS,
      branch_source: 'local',
      require_clean_base: true,
      doc_review: 'required',
    },
    qa: { acceptance_contract: 'strict' },
    core: { review: 'required' },
    resources: { min_free_ram_gb: 4 },
    jira: {
      filter_by_assignee: true,
      status_map: {},
      excluded_statuses: [],
      architecture_epic_id: null,
      transitions: { in_review: null, in_progress: null, qa_status: null, reopen: null, done: null },
    },
    graphify:     { enabled: false },
    integrations: { n8n: { enabled: false, workflows: [] } },
    // `enabled:false` = deploy no aplica; el wizard lo activa si hay targets.
    deploy:       { enabled: false, targets: [] },
  }

  // ── 3. Graphify global config ──────────────────────────────────────────────
  await wizardGlobalConfig(harness)

  // ── 4. Jira status exclusions ──────────────────────────────────────────────
  harness.jira.excluded_statuses = await wizardExcludedStatuses(projectKey)

  // ── 5. Jira transitions ────────────────────────────────────────────────────
  harness.jira.transitions = await wizardTransitions(projectKey)

  // ── 6. GitHub ──────────────────────────────────────────────────────────────
  await wizardGitHub(harness, mcp, cwd)

  // ── 7. Mode-specific (remote / oss / retrofit) ─────────────────────────────
  if (options.remote)   await initRemote(options.remote, cwd)
  else if (options.oss) await initOss(options.oss, cwd)
  else if (options.retrofit) await initRetrofit(cwd)

  // ── 7b. Base branch real (A-03) ───────────────────────────────────────────
  // `init` deja la clave escrita con el default del remoto; nunca se delega a
  // un alias posterior que un agente pueda cambiar sin revisión.
  harness.project.base_branch = await detectInitBaseBranch(cwd)

  // ── 8. Architecture epic ───────────────────────────────────────────────────
  const epicResult = await wizardArchitectureEpic(projectKey)
  harness.jira.architecture_epic_id = epicResult.key
  const architectureEpicTicket = epicResult.fetchedTicket

  // ── 9. Deployment targets ──────────────────────────────────────────────────
  const deploymentTargets = await wizardDeployment(harness, mcp, cwd)

  // ── 9-bis. Credenciales/APIs y servidores MCP (genéricos) ──────────────────
  {
    const secretRes = await wizardMcpSecrets(mcp, { askFirst: true })
    mcp = secretRes.mcp
    if (secretRes.changed) await saveMcpConfig(mcp, cwd)
    const serversRes = await wizardMcpServers(harness, mcp, { askFirst: true, cwd })
    harness = serversRes.config
    mcp = serversRes.mcp
    if (serversRes.envUpdates && Object.keys(serversRes.envUpdates).length > 0) {
      await upsertEnvFile(cwd, serversRes.envUpdates)
      console.log(chalk.green(`  ✓ .env actualizado: ${Object.keys(serversRes.envUpdates).join(', ')}\n`))
    }
    if (serversRes.changed) await saveMcpConfig(mcp, cwd)
  }

  // ── 10. Save all config (harness + mcp already saved) ─────────────────────
  await saveHarnessConfig(harness, cwd)
  // Los targets contienen host/usuario/path: van al overlay local, no al
  // contrato compartido. `deploy.enabled` sí queda en shared.
  if (deploymentTargets.length > 0) {
    const local = await loadLocalConfig(cwd).catch(() => null) ?? {}
    local.deploy = { ...(local.deploy ?? {}), targets: deploymentTargets }
    await saveLocalConfig(local, cwd)
  }

  // ── 10b. Perfil detectado (WP0.6) ─────────────────────────────────────────
  // No inventa: solo detecta lo inequívoco (p. ej. runner desde package.json).
  try {
    const effective = await loadEffectiveConfig(cwd)
    const profile = await buildDetectedProfile({
      cwd,
      config: effective.effective,
      hashes: effective.hashes,
    })
    await writeProfile(cwd, profile)
  } catch (err) {
    console.log(chalk.yellow(`  ⚠ Perfil no generado: ${err.message}`))
  }

  // `init --retrofit` marca reindex pendiente; no reindexa (M17.3).
  if (options.retrofit && harness.graphify?.enabled) {
    await markNeedsReindex(cwd, ['retrofit_detected']).catch(() => {})
  }

  // ── 11. Scaffold + git hooks ───────────────────────────────────────────────
  const spinner = ora('Generating harness scaffold...').start()
try {
  await generateScaffold(cwd, { projectKey })
  spinner.succeed('Scaffold generated')
} catch (err) {
  spinner.fail(`Scaffold generation failed: ${err.message}`)
  console.log(chalk.yellow('\n  Partial files may have been created. Review and re-run harness init.\n'))
  process.exit(1)
}
  await installGitHooks(cwd)
  await writeToolingManifest(cwd).catch(() => {})

  // ── 12. Architecture doc ───────────────────────────────────────────────────
  await setupArchitectureDoc(cwd, options, architectureEpicTicket)

  // 12b. Docs propios: descubrir docs/** y construir los contratos que falten.
  // `init --retrofit` y `init --remote/--oss` ven documentos ya existentes.
  try {
    const docs = await syncProjectDocContracts(cwd, harness.project ?? {})
    if (docs.added.length > 0) {
      harness.project = docs.project
      await saveHarnessConfig(harness, cwd)
      console.log(chalk.gray(
        `  project.doc_contracts: ${docs.added.length} documento(s) del proyecto detectado(s)`
      ))
      // Los prompts ya se generaron antes de conocer estos docs; se
      // regeneran sin pisar personalizaciones existentes.
      const { ensureToolingAfterCheckout } = await import('../scaffold/toolingLifecycle.js')
      await ensureToolingAfterCheckout(cwd, { force: true }).catch(() => {})
    }
  } catch (err) {
    console.log(chalk.yellow(`  ? project.doc_contracts no se pudo construir: ${err.message}`))
  }

  // ── 13. Environment check ──────────────────────────────────────────────────
  await verifyEnvironment(cwd)

  await appendHistory('harness init completed', cwd)
  console.log(chalk.green('\n✓ Harness initialized successfully!\n'))
  console.log(chalk.cyan('Next: harness list — to see your tickets\n'))
}

// ─── Jira credentials ─────────────────────────────────────────────────────────

async function setupJiraCredentials(cwd) {
  let existing = null
  if (await pathExists(join(cwd, 'mcp.config.json'))) {
    try {
      existing = await loadMcpConfig(cwd)
      const cur = existing.jira ?? {}
      console.log(chalk.gray(
        `  Jira actual: ${cur.base_url ?? '(sin URL)'} · ${cur.email ?? '(sin email)'} · token ${cur.token ? 'configurado' : 'ausente'}`
      ))
      const { keep } = await inquirer.prompt([{
        type: 'confirm', name: 'keep',
        message: '¿Mantener credenciales actuales de Jira? (No = editar)',
        default: true,
      }])
      if (keep) return existing
    } catch {
      console.log(chalk.yellow('Existing mcp.config.json is invalid. Re-entering credentials.\n'))
    }
  }
  const prev = existing?.jira ?? {}
  const answers = await inquirer.prompt([
    {
      type: 'input', name: 'base_url',
      message: 'Jira base URL (e.g. https://company.atlassian.net):',
      default: prev.base_url ?? '',
      validate: v => /^https?:\/\//.test(String(v).trim()) || 'URL http(s) válida',
    },
    {
      type: 'input', name: 'email', message: 'Jira email:',
      default: prev.email ?? '',
      validate: v => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(v).trim()) || 'Email válido',
    },
    {
      type: 'password', name: 'token',
      message: prev.token ? 'Jira API token (Enter = mantener):' : 'Jira API token:',
      mask: '*',
    },
  ])
  const mcp = { ...(existing ?? {}) }
  mcp.jira = {
    base_url: String(answers.base_url).trim(),
    email: String(answers.email).trim(),
    token: String(answers.token ?? '') || prev.token,
  }
  await saveMcpConfig(mcp, cwd)
  return mcp
}

// ─── Graphify global config ───────────────────────────────────────────────────

async function wizardGlobalConfig(harness) {
  const config = await loadGlobalConfig()
  const { enable } = await inquirer.prompt([{
    type: 'confirm', name: 'enable',
    message: `¿Habilitar Graphify? (ChromaDB localhost:${config.chromadb.port}, Ollama ${config.graphify.ollama_url})`,
    default: true,
  }])

  harness.graphify.enabled = enable

  if (!enable) return

  const { customize } = await inquirer.prompt([{
    type: 'confirm', name: 'customize',
    message: '¿Personalizar URLs de ChromaDB y Ollama?',
    default: false,
  }])

  if (customize) {
    const answers = await inquirer.prompt([
      { type: 'input', name: 'port',      message: 'Puerto ChromaDB:', default: String(config.chromadb.port) },
      { type: 'input', name: 'ollamaUrl', message: 'URL Ollama:',      default: config.graphify.ollama_url  },
    ])
    config.chromadb.port       = parseInt(answers.port)
    config.graphify.ollama_url = answers.ollamaUrl
    await saveGlobalConfig(config)
    console.log(chalk.green('  ✓ ~/.harness/config.json actualizado\n'))
  }

  // Siempre copiar las URLs al harness.config.json (personalizadas o default)
  harness.graphify.chromadb_url = `http://localhost:${config.chromadb.port}`
  harness.graphify.ollama_url   = config.graphify.ollama_url
}

// ─── Jira status exclusions ───────────────────────────────────────────────────

async function wizardExcludedStatuses(projectKey) {
  const spinner = ora('Loading project statuses...').start()
  try {
    const statuses = await getAllStatuses(projectKey)
    spinner.stop()
    console.log(chalk.cyan('\nProject Jira statuses:\n'))
    for (const its of statuses) {
      for (const s of its.statuses ?? []) {
        console.log(`  ${s.name.padEnd(25)} [${s.statusCategory?.name ?? 'unknown'}]`)
      }
    }
    const { toExclude } = await inquirer.prompt([{
      type: 'input', name: 'toExclude',
      message: 'Statuses to exclude? (comma-separated, or Enter to skip):',
    }])
    return toExclude ? toExclude.split(',').map(s => s.trim()).filter(Boolean) : []
  } catch {
    spinner.warn('Could not load statuses. Continuing without exclusions.')
    return []
  }
}

// ─── Jira transitions ─────────────────────────────────────────────────────────

async function wizardTransitions(projectKey) {
  try {
    const tickets = await search(`project = "${projectKey}" ORDER BY created DESC`, 'summary,status')
    if (!tickets.length) {
      console.log(chalk.yellow('\nNo tickets found — configure jira.transitions manually in harness.config.json\n'))
      return { in_review: null, in_progress: null, qa_status: null, reopen: null, done: null }
    }
    return await wizardMapTransitions(projectKey, tickets[0].key)
  } catch {
    return { in_review: null, in_progress: null, qa_status: null, reopen: null, done: null }
  }
}

// ─── GitHub ───────────────────────────────────────────────────────────────────

async function wizardGitHub(harness, mcp, cwd) {
  const { repo } = await inquirer.prompt([{
    type: 'input', name: 'repo',
    message: 'GitHub repo (owner/repo), o Enter para omitir:',
    default: '',
  }])
  if (repo) harness.project.github_repo = repo

  if (!repo) return

  const { method } = await inquirer.prompt([{
    type: 'list', name: 'method',
    message: 'GitHub authentication:',
    choices: [
      { name: '[T] Token PAT',         value: 'T' },
      { name: '[K] SSH key',           value: 'K' },
      { name: '[M] Configure manually', value: 'M' },
    ],
  }])

  if (method === 'T') {
    const { token } = await inquirer.prompt([{
      type: 'password', name: 'token', message: 'GitHub PAT:', mask: '*',
    }])
    mcp.github = { token }
    await saveMcpConfig(mcp, cwd)
    console.log(chalk.green('  ✓ GitHub token saved\n'))
  } else if (method === 'K') {
    const { sshPath } = await inquirer.prompt([{
      type: 'input', name: 'sshPath', message: 'SSH key path:', default: '~/.ssh/id_rsa',
    }])
    mcp.github = { ssh_key_path: sshPath }
    await saveMcpConfig(mcp, cwd)
    console.log(chalk.green('  ✓ SSH key path saved\n'))
  } else {
    console.log(chalk.yellow('  Add GitHub credentials manually to mcp.config.json under "github"\n'))
  }
}

// ─── Architecture epic ────────────────────────────────────────────────────────

async function wizardArchitectureEpic(projectKey) {
  const spinner = ora('Looking for Architecture Base Epic...').start()
  try {
    const existing = await search(
      `project = "${projectKey}" AND labels = "${HARNESS_LABELS.ARCHITECTURE}" AND issuetype = Epic`
    )
    if (existing.length > 0) {
  const epicKey = existing[0].key
  spinner.succeed(`Found Architecture Epic: ${epicKey}`)
  return { key: existing[0].key, fetchedTicket: await getTicket(existing[0].key).catch(() => null) }
  }
    spinner.info('No Architecture Base Epic found')
  } catch (err) {
    spinner.warn(`Could not search for Architecture Epic: ${err.message}`)
  }

  const { action } = await inquirer.prompt([{
    type: 'list', name: 'action',
    message: 'Architecture Base Epic not found:',
    choices: [
      { name: '[C] Create now (recommended)', value: 'C' },
      { name: '[M] Create manually and run harness scan', value: 'M' },
    ],
  }])

  if (action === 'M') {
    console.log(chalk.yellow('\n  Create an Epic with label: harness:architecture'))
    console.log(chalk.yellow('  Then update harness.config.json: jira.architecture_epic_id\n'))
    return { key: null, fetchedTicket: null }
  }

  const spinner2 = ora('Creating Architecture Base Epic...').start()
  try {
    const epic = await createIssue({
      project: { key: projectKey },
      issuetype: { name: 'Epic' },
      summary: 'Arquitectura: Base del proyecto',
      labels: ['harness:ready', HARNESS_LABELS.ARCHITECTURE],
    })
    spinner2.succeed(`Created: ${epic.key}`)
    return { key: epic.key, fetchedTicket: null }
  } catch (err) {
    spinner2.fail(`Could not create epic: ${err.message}`)
    return { key: null, fetchedTicket: null }
  }
}

// ─── Deployment wizard ────────────────────────────────────────────────────────

async function wizardDeployment(harness, mcp, cwd) {
  const { configure } = await inquirer.prompt([{
    type: 'confirm', name: 'configure',
    message: '¿Configurar deployment ahora?', default: false,
  }])
  if (!configure) return []

  const targets = []
  let addMore = true

  while (addMore) {
    const { adapter } = await inquirer.prompt([{
      type: 'list', name: 'adapter',
      message: 'Tipo de adaptador:',
      choices: [
        { name: 'root       — VPS con SSH + Docker Compose', value: 'root'       },
        { name: 'panel      — CloudPanel u otro panel',      value: 'panel'      },
        { name: 'restricted — Hosting compartido',           value: 'restricted' },
        { name: 'n8n        — Workflows vía MCP',            value: 'n8n'        },
        { name: 'gcp        — Google Cloud Run',             value: 'gcp'        },
        { name: 'aws        — AWS ECS/EC2',                  value: 'aws'        },
        { name: 'azure      — Azure Web App',                value: 'azure'      },
      ],
    }])

    const baseQuestions = [
      { type: 'input', name: 'name', message: 'Nombre del target:', default: adapter },
    ]
    const serverQuestions = ['root', 'panel', 'restricted'].includes(adapter) ? [
      { type: 'input', name: 'host', message: 'Host o IP:', validate: v => v.trim().length > 0 || 'Requerido' },
      { type: 'input', name: 'user', message: 'Usuario SSH:', default: 'root' },
      { type: 'input', name: 'path', message: 'Ruta en el servidor:', validate: v => v.trim().length > 0 || 'Requerido' },
    ] : []

    const answers = await inquirer.prompt([...baseQuestions, ...serverQuestions])
    const target = { name: answers.name, adapter }
    if (answers.host) target.host = answers.host
    if (answers.user) target.user = answers.user
    if (answers.path) target.path = answers.path

    // Campos extra por adapter (antes el wizard los omitía y quedaba incompleto)
    if (['root', 'panel'].includes(adapter)) {
      const extra = await inquirer.prompt([
        { type: 'input', name: 'repo', message: 'Repo git (vacío = project.github_repo):', default: '' },
        { type: 'input', name: 'branch', message: 'Rama:', default: 'main' },
        { type: 'input', name: 'compose_file', message: 'Compose file (vacío = autodetectar):', default: '' },
        { type: 'input', name: 'health_url', message: 'Health URL (vacío = sin check):', default: '' },
        { type: 'input', name: 'ssh_key', message: 'SSH key path (vacío = ~/.ssh/id_rsa):', default: '' },
        { type: 'input', name: 'deploy_excludes', message: 'Excludes extra de prod (coma, vacío = defaults):', default: '' },
        { type: 'input', name: 'port', message: 'Puerto SSH:', default: '22', validate: v => { const n = parseInt(v); return (n >= 1 && n <= 65535) || 'Puerto 1-65535' } },
        { type: 'input', name: 'env', message: 'Env (prod/staging):', default: 'prod', validate: v => ['prod', 'staging'].includes(v) || 'prod|staging' },
      ])
      if (extra.repo) target.repo = extra.repo
      if (extra.branch) target.branch = extra.branch
      if (extra.compose_file) target.compose_file = extra.compose_file
      if (extra.health_url) target.health_url = extra.health_url
      if (extra.ssh_key) target.ssh_key = extra.ssh_key
      if (extra.deploy_excludes) target.deploy_excludes = extra.deploy_excludes.split(',').map(s => s.trim()).filter(Boolean)
      const p = parseInt(extra.port); if (Number.isInteger(p) && p >= 1 && p <= 65535 && p !== 22) target.port = p
      if (extra.env) target.env = extra.env
      // La passphrase vive en mcp.config.json (no commiteado), nunca en el target
      await maybePromptSshPassphrase(extra.ssh_key, mcp, cwd)
      await maybePromptSshPassword(mcp, cwd)
    }
    if (adapter === 'restricted') {
      const extra = await inquirer.prompt([
        { type: 'input', name: 'build_command', message: 'Build command (ej. npm run build):', default: '' },
        { type: 'input', name: 'build_dir', message: 'Build dir:', default: 'dist' },
        { type: 'input', name: 'excludes', message: 'Excludes coma-separados (ej. .env,uploads):', default: '.env' },
        { type: 'input', name: 'health_url', message: 'Health URL:', default: '' },
        { type: 'input', name: 'ssh_key', message: 'SSH key path (vacío = default):', default: '' },
        { type: 'input', name: 'port', message: 'Puerto SSH (vacío = 22):', default: '', validate: v => v === '' || ((parseInt(v) >= 1 && parseInt(v) <= 65535) || 'Puerto 1-65535') },
        { type: 'input', name: 'env', message: 'Env:', default: 'prod', validate: v => ['prod', 'staging'].includes(v) || 'prod|staging' },
      ])
      if (extra.build_command) target.build_command = extra.build_command
      if (extra.build_dir) target.build_dir = extra.build_dir
      if (extra.excludes) target.excludes = extra.excludes.split(',').map(s => s.trim()).filter(Boolean)
      if (extra.health_url) target.health_url = extra.health_url
      if (extra.ssh_key) target.ssh_key = extra.ssh_key
      const rp = parseInt(extra.port); if (Number.isInteger(rp) && rp >= 1 && rp <= 65535) target.port = rp
      if (extra.env) target.env = extra.env
      await maybePromptSshPassphrase(extra.ssh_key, mcp, cwd)
      await maybePromptSshPassword(mcp, cwd)
    }
    if (adapter === 'gcp') {
      const extra = await inquirer.prompt([
        { type: 'input', name: 'service', message: 'Cloud Run service:' },
        { type: 'input', name: 'region', message: 'Región:', default: 'us-central1' },
        { type: 'input', name: 'image', message: 'Imagen (vacío = build desde fuente):', default: '' },
      ])
      Object.assign(target, Object.fromEntries(Object.entries(extra).filter(([, v]) => v)))
    }
    if (adapter === 'aws') {
      const extra = await inquirer.prompt([
        { type: 'input', name: 'cluster', message: 'ECS cluster:' },
        { type: 'input', name: 'service', message: 'ECS service:' },
        { type: 'input', name: 'region', message: 'Región (vacío = default):', default: '' },
        { type: 'input', name: 'image', message: 'Imagen base (para rollback):', default: '' },
      ])
      Object.assign(target, Object.fromEntries(Object.entries(extra).filter(([, v]) => v)))
    }
    if (adapter === 'azure') {
      const extra = await inquirer.prompt([
        { type: 'input', name: 'app_name', message: 'App name:' },
        { type: 'input', name: 'resource_group', message: 'Resource group:' },
        { type: 'input', name: 'slot', message: 'Slot (vacío = production):', default: '' },
      ])
      Object.assign(target, Object.fromEntries(Object.entries(extra).filter(([, v]) => v)))
    }

    if (adapter === 'n8n') {
      if (!mcp.n8n) {
        const { n8nUrl, n8nKey } = await inquirer.prompt([
          { type: 'input',    name: 'n8nUrl', message: 'URL instancia n8n:' },
          { type: 'password', name: 'n8nKey', message: 'API Key n8n:', mask: '*' },
        ])
        mcp.n8n = { url: n8nUrl, api_key: n8nKey }
        await saveMcpConfig(mcp, cwd)
      }
      const { workflows } = await inquirer.prompt([{
        type: 'input', name: 'workflows',
        message: 'IDs de workflows (separados por coma):',
      }])
      target.workflows = workflows.split(',').map(w => w.trim()).filter(Boolean)
      harness.integrations.n8n.enabled   = true
      harness.integrations.n8n.workflows = target.workflows
    }

    targets.push(target)
    const { more } = await inquirer.prompt([{
      type: 'confirm', name: 'more', message: '¿Añadir otro target?', default: false,
    }])
    addMore = more
  }

  if (targets.length) {
    harness.deploy = { ...(harness.deploy ?? {}), enabled: true, targets: [] }
    console.log(chalk.green(`\n  ✓ ${targets.length} target(s) configurados (harness.config.local.json)\n`))
  }
  return targets
}

async function detectInitBaseBranch(cwd) {
  try {
    const { default: simpleGit } = await import('simple-git')
    const git = simpleGit(cwd)
    if (!await git.checkIsRepo().catch(() => false)) return 'main'
    return await detectRemoteDefaultBranch(cwd)
      || detectDefaultBranch(await git.branchLocal())
  } catch {
    return 'main'
  }
}

// ─── Architecture doc ─────────────────────────────────────────────────────────

async function setupArchitectureDoc(cwd, options, epicTicket = null) {
  const archPath = join(cwd, 'docs', 'architecture.md')
  if (options.remote || options.oss || options.retrofit) {
    if (!await pathExists(archPath)) {
      console.log(chalk.cyan('\n📐 Setting up architecture documentation...\n'))
      await requestArchitectAnalysis(cwd)
      await waitForArchitectureApproval(cwd)
    } else {
      console.log(chalk.gray('  docs/architecture.md already exists. Review if needed.\n'))
    }
  } else {
  await ensureDir(join(cwd, 'docs'))

  // Intentar leer descripción de la epic de arquitectura
  const epicDescription = extractEpicDescription(epicTicket)

  if (epicDescription && epicDescription.length >= 200) {
    console.log(chalk.cyan('\n📐 Generando architecture.md desde la Epic de Arquitectura en Jira...\n'))
    await writeFile(archPath, epicDescription, 'utf8')
    console.log(chalk.gray(epicDescription.slice(0, 500)))
    if (epicDescription.length > 500) console.log(chalk.gray('  ...(ver archivo completo)\n'))
    const { approve } = await inquirer.prompt([{
      type: 'confirm', name: 'approve',
      message: 'architecture.md generado desde la Epic. ¿Aprobar?', default: true,
    }])
    console.log(approve
      ? chalk.green('  ✓ Architecture aprobado\n')
      : chalk.yellow('\nEdita docs/architecture.md y continúa.\n'))
  } else {
    // Fallback: epic sin contenido suficiente o sin epic → 6 preguntas
    if (epicTicket) {
      console.log(chalk.yellow('\n⚠ La Epic de Arquitectura tiene contenido insuficiente. Usando entrevista.\n'))
    } else {
      console.log(chalk.cyan('\n📐 New project — documenting architecture.\n'))
    }
    const answers = await interviewForNewProject(cwd)
    const doc = generateArchitectureDoc(answers)
    await writeFile(archPath, doc, 'utf8')
    const { approve } = await inquirer.prompt([{
      type: 'confirm', name: 'approve',
      message: 'Architecture doc generated. Approve?', default: true,
    }])
    console.log(approve
      ? chalk.green('  ✓ Architecture approved\n')
      : chalk.yellow('\nEdit docs/architecture.md then continue.\n'))
  }
  }
}

// ─── Environment check ────────────────────────────────────────────────────────

async function verifyEnvironment(cwd) {
  const checks = []
  const major = parseInt(process.version.slice(1))
  checks.push({ name: 'Node.js >= 20', ok: major >= 20, detail: process.version })

  try {
    const { default: simpleGit } = await import('simple-git')
    const v = await simpleGit(cwd).version()
    checks.push({ name: 'git available', ok: true, detail: v.installed ? 'installed' : 'not found' })
  } catch {
    checks.push({ name: 'git available', ok: false, detail: 'not found' })
  }

  const jiraOk = await ping()
  checks.push({ name: 'Jira connection', ok: jiraOk.ok, detail: jiraOk.ok ? 'connected' : jiraOk.error })

  // R19.4 — verificar Playwright
  try {
    const { execSync } = await import('child_process')
    execSync('npx playwright --version', { stdio: 'pipe' })
    checks.push({ name: 'Playwright', ok: true, detail: 'installed' })
  } catch {
    checks.push({
      name: 'Playwright',
      ok: false,
      detail: 'not found — instalar con: npm install -D @playwright/test && npx playwright install',
    })
  }

  try {
    const { pingChroma } = await import('../graphify/client.js')
    const ok = await pingChroma()
    checks.push({ name: 'ChromaDB (Graphify)', ok, detail: ok ? 'activo' : 'no disponible — Graphify desactivado' })
  } catch {
    checks.push({ name: 'ChromaDB (Graphify)', ok: false, detail: 'no disponible — Graphify desactivado' })
  }

  console.log(chalk.cyan('\n── Environment Check ──────────────────────────────\n'))
  for (const c of checks) {
    const icon = c.ok ? chalk.green('✓') : chalk.red('✗')
    console.log(`  ${icon} ${c.name.padEnd(25)} ${chalk.gray(c.detail)}`)
  }
  console.log()
  if (checks.some(c => !c.ok)) {
    console.log(chalk.yellow('⚠ Some checks failed. Resolve before proceeding.\n'))
  }
}

// ─── Mode helpers ─────────────────────────────────────────────────────────────

async function initRemote(url, cwd) {
  const { default: simpleGit } = await import('simple-git')
  const spinner = ora(`Cloning ${url}...`).start()
  try {
    await simpleGit().clone(url, cwd)
    spinner.succeed('Repository cloned')
  } catch (err) {
    spinner.fail(`Clone failed: ${err.message}`)

    // R2.3 — si el error sugiere auth, ofrecer wizard
    const isAuthError = /auth|credential|permission|denied|403|401|not found/i.test(err.message)
    if (!isAuthError) process.exit(1)

    console.log(chalk.yellow('\nEl repositorio parece ser privado o requiere autenticación.\n'))
    const { authMethod } = await inquirer.prompt([{
      type: 'list', name: 'authMethod',
      message: 'Método de autenticación:',
      choices: [
        { name: '[T] Token PAT', value: 'T' },
        { name: '[K] Usar llave SSH existente', value: 'K' },
        { name: '[M] Configurar manualmente y reintentar', value: 'M' },
      ],
    }])

    if (authMethod === 'T') {
      const { token } = await inquirer.prompt([{
        type: 'password', name: 'token', message: 'GitHub Personal Access Token:',
      }])
      // Inyectar token en la URL
      const authedUrl = url.replace('https://', `https://${token}@`)
      const spinner2 = ora('Cloning with token...').start()
      try {
        await simpleGit().clone(authedUrl, cwd)
        spinner2.succeed('Repository cloned with token')
      } catch (e2) { spinner2.fail(`Clone failed: ${e2.message}`); process.exit(1) }

    } else if (authMethod === 'K') {
      // `ls ~/.ssh` truena en Windows — fs multiplataforma en su lugar
      const { homedir } = await import('os')
      const { readdir } = await import('fs/promises')
      const { join } = await import('path')
      let sshKeys = []
      try {
        sshKeys = (await readdir(join(homedir(), '.ssh')))
          .filter(f => f.endsWith('.pub'))
          .map(f => join(homedir(), '.ssh', f))
      } catch { sshKeys = [] }
      if (sshKeys.length === 0) {
        console.log(chalk.yellow('No SSH keys found in ~/.ssh/. Configure one first.\n'))
        process.exit(1)
      }
      const { key } = await inquirer.prompt([{
        type: 'list', name: 'key',
        message: 'Selecciona la llave SSH a usar:',
        choices: sshKeys,
      }])
      // Clone vía SSH convirtiendo URL (sin duplicar .git si ya termina en .git)
      const sshUrl = url.replace('https://github.com/', 'git@github.com:').replace(/(\.git)?\/?$/, '.git')
      const spinner2 = ora(`Cloning via SSH with ${key}...`).start()
      try {
        const env = { ...process.env, GIT_SSH_COMMAND: `ssh -i ${key.replace('.pub', '')}` }
        await simpleGit({ env }).clone(sshUrl, cwd)
        spinner2.succeed('Repository cloned via SSH')
      } catch (e2) { spinner2.fail(`Clone failed: ${e2.message}`); process.exit(1) }

    } else {
      console.log(chalk.yellow('\nConfigura tu acceso manualmente y vuelve a ejecutar:\n'))
      console.log(chalk.cyan(`  harness init --remote ${url}\n`))
      process.exit(0)
    }
  }
}

async function initOss(url, cwd) {
  const { default: simpleGit } = await import('simple-git')
  const spinner = ora(`Cloning OSS repo ${url}...`).start()
  try {
    await simpleGit().clone(url, cwd)
    spinner.succeed('OSS repository cloned')
    const { scanProject } = await import('../retrofit/scanner.js')
    await scanProject(cwd)
  } catch (err) {
    spinner.fail(`Clone failed: ${err.message}`)
    process.exit(1)
  }
}

async function initRetrofit(cwd) {
  const { scanProject } = await import('../retrofit/scanner.js')
  await scanProject(cwd)
}

function extractEpicDescription(epicTicket) {
  if (!epicTicket?.fields?.description) return null
  const desc = epicTicket.fields.description
  // La API de Jira devuelve description como ADF (objeto) o string plano
  if (typeof desc === 'string') return desc
  // Extraer texto plano del ADF
  if (desc?.content) {
    return extractAdfText(desc)
  }
  return null
}

