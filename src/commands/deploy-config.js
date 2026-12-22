import inquirer from 'inquirer'
import chalk from 'chalk'
import { join } from 'path'
import fsExtra from 'fs-extra'
import { loadHarnessConfig, loadMcpConfig, loadLocalConfig, saveHarnessConfig, saveLocalConfig, saveMcpConfig } from '../config/loader.js'
import { maybePromptSshPassphrase, maybePromptSshPassword } from '../deploy/passphrase.js'
import { restoreCurrentBranchStash } from '../git/branches.js'

export async function promptTarget(mcp, harness, cwd, preset = {}, opts = {}) {
  const persistSecrets = opts.persistSecrets !== false
  let adapter = preset.adapter
  if (opts.lockAdapter && adapter) {
    console.log(chalk.gray(`  Adapter fijo: ${adapter} (para cambiarlo, elimina y crea de nuevo)\n`))
  } else {
    const a = await inquirer.prompt([{
      type: 'list', name: 'adapter',
      message: 'Tipo de adaptador:',
      choices: [
        { name: 'root       — VPS con SSH + Docker Compose', value: 'root' },
        { name: 'panel      — CloudPanel u otro panel', value: 'panel' },
        { name: 'restricted — Hosting compartido', value: 'restricted' },
        { name: 'n8n        — Workflows vía MCP', value: 'n8n' },
        { name: 'gcp        — Google Cloud Run', value: 'gcp' },
        { name: 'aws        — AWS ECS/EC2', value: 'aws' },
        { name: 'azure      — Azure Web App', value: 'azure' },
      ],
    }])
    adapter = a.adapter
  }
  const base = await inquirer.prompt([
    { type: 'input', name: 'name', message: 'Nombre del target:', default: preset.name ?? adapter, validate: v => v.trim().length > 0 || 'Requerido' },
  ])
  const target = { name: base.name.trim(), adapter }
  if (['root', 'panel', 'restricted'].includes(adapter)) {
    const s = await inquirer.prompt([
      { type: 'input', name: 'host', message: 'Host o IP:', default: preset.host ?? '', validate: v => v.trim().length > 0 || 'Requerido' },
      { type: 'input', name: 'user', message: 'Usuario SSH:', default: preset.user ?? 'root', validate: v => v.trim().length > 0 || 'Requerido' },
      { type: 'input', name: 'path', message: 'Ruta en el servidor:', default: preset.path ?? '', validate: v => v.trim().length > 0 || 'Requerido' },
    ])
    target.host = s.host.trim()
    target.user = s.user.trim()
    target.path = s.path.trim()
  }
  if (['root', 'panel'].includes(adapter)) {
    const e = await inquirer.prompt([
      { type: 'input', name: 'repo', message: 'Repo git (vacío = project.github_repo):', default: preset.repo ?? '' },
      { type: 'input', name: 'branch', message: 'Rama:', default: preset.branch ?? 'main' },
      { type: 'input', name: 'compose_file', message: 'Compose file (vacío = autodetectar):', default: preset.compose_file ?? '' },
      { type: 'input', name: 'health_url', message: 'Health URL (vacío = sin check):', default: preset.health_url ?? '', validate: healthValidate },
      { type: 'input', name: 'ssh_key', message: 'SSH key path (vacío = ~/.ssh/id_rsa):', default: preset.ssh_key ?? '' },
      { type: 'input', name: 'deploy_excludes', message: 'Excludes extra de prod (coma, vacío = solo defaults):', default: (preset.deploy_excludes ?? []).join(',') },
      { type: 'input', name: 'port', message: 'Puerto SSH:', default: String(preset.port ?? 22), validate: v => (parseInt(v) >= 1 && parseInt(v) <= 65535) || 'Puerto 1-65535' },
      { type: 'input', name: 'env', message: 'Env (prod/staging):', default: preset.env ?? 'prod', validate: v => ['prod', 'staging'].includes(v) || 'prod|staging' },
    ])
    if (e.repo) target.repo = e.repo.trim()
    if (e.branch) target.branch = e.branch.trim()
    if (e.compose_file) target.compose_file = e.compose_file.trim()
    if (e.health_url) target.health_url = e.health_url.trim()
    if (e.ssh_key) target.ssh_key = e.ssh_key.trim()
    if (e.deploy_excludes) target.deploy_excludes = e.deploy_excludes.split(',').map(s => s.trim()).filter(Boolean)
    const p = parseInt(e.port); if (Number.isInteger(p) && p >= 1 && p <= 65535 && p !== 22) target.port = p
    if (e.env) target.env = e.env
    // La passphrase vive en mcp.config.json (no commiteado), nunca en el target
    await maybePromptSshPassphrase(e.ssh_key, mcp, cwd, { persist: persistSecrets })
    await maybePromptSshPassword(mcp, cwd, { persist: persistSecrets })
  }
  if (adapter === 'restricted') {
    const e = await inquirer.prompt([
      { type: 'input', name: 'build_command', message: 'Build command:', default: preset.build_command ?? '' },
      { type: 'input', name: 'build_dir', message: 'Build dir:', default: preset.build_dir ?? 'dist' },
      { type: 'input', name: 'excludes', message: 'Excludes coma-separados:', default: (preset.excludes ?? ['.env']).join(',') },
      { type: 'input', name: 'health_url', message: 'Health URL:', default: preset.health_url ?? '', validate: healthValidate },
      { type: 'input', name: 'ssh_key', message: 'SSH key path:', default: preset.ssh_key ?? '' },
      { type: 'input', name: 'port', message: 'Puerto SSH:', default: String(preset.port ?? 22), validate: v => (parseInt(v) >= 1 && parseInt(v) <= 65535) || 'Puerto 1-65535' },
      { type: 'input', name: 'env', message: 'Env:', default: preset.env ?? 'prod', validate: v => ['prod', 'staging'].includes(v) || 'prod|staging' },
    ])
    if (e.build_command) target.build_command = e.build_command.trim()
    if (e.build_dir) target.build_dir = e.build_dir.trim()
    if (e.excludes) target.excludes = e.excludes.split(',').map(s => s.trim()).filter(Boolean)
    if (e.health_url) target.health_url = e.health_url.trim()
    if (e.ssh_key) target.ssh_key = e.ssh_key.trim()
    const p = parseInt(e.port); if (Number.isInteger(p) && p >= 1 && p <= 65535 && p !== 22) target.port = p
    if (e.env) target.env = e.env
    await maybePromptSshPassphrase(e.ssh_key, mcp, cwd, { persist: persistSecrets })
    await maybePromptSshPassword(mcp, cwd, { persist: persistSecrets })
  }
  if (adapter === 'gcp') {
    const e = await inquirer.prompt([
      { type: 'input', name: 'service', message: 'Cloud Run service:', default: preset.service ?? '', validate: v => v.trim().length > 0 || 'Requerido' },
      { type: 'input', name: 'region', message: 'Región:', default: preset.region ?? 'us-central1' },
      { type: 'input', name: 'image', message: 'Imagen:', default: preset.image ?? '' },
    ])
    Object.assign(target, Object.fromEntries(Object.entries(e).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]).filter(([, v]) => v)))
  }
  if (adapter === 'aws') {
    const e = await inquirer.prompt([
      { type: 'input', name: 'cluster', message: 'ECS cluster:', default: preset.cluster ?? '', validate: v => v.trim().length > 0 || 'Requerido' },
      { type: 'input', name: 'service', message: 'ECS service:', default: preset.service ?? '', validate: v => v.trim().length > 0 || 'Requerido' },
      { type: 'input', name: 'region', message: 'Región:', default: preset.region ?? '' },
      { type: 'input', name: 'image', message: 'Imagen base:', default: preset.image ?? '' },
    ])
    Object.assign(target, Object.fromEntries(Object.entries(e).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]).filter(([, v]) => v)))
  }
  if (adapter === 'azure') {
    const e = await inquirer.prompt([
      { type: 'input', name: 'app_name', message: 'App name:', default: preset.app_name ?? '', validate: v => v.trim().length > 0 || 'Requerido' },
      { type: 'input', name: 'resource_group', message: 'Resource group:', default: preset.resource_group ?? '', validate: v => v.trim().length > 0 || 'Requerido' },
      { type: 'input', name: 'slot', message: 'Slot:', default: preset.slot ?? '' },
    ])
    Object.assign(target, Object.fromEntries(Object.entries(e).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]).filter(([, v]) => v)))
  }
  if (adapter === 'n8n') {
    if (!mcp.n8n) {
      const n = await inquirer.prompt([
        { type: 'input', name: 'n8nUrl', message: 'URL instancia n8n:', validate: v => v.trim().length > 0 || 'Requerido' },
        { type: 'password', name: 'n8nKey', message: 'API Key n8n:', mask: '*', validate: v => v.trim().length > 0 || 'Requerido' },
      ])
      // Merge con el archivo crudo para no machacar jira/github si mcp venía vacío
      let raw = {}
      try { raw = JSON.parse(await fsExtra.readFile(join(cwd, 'mcp.config.json'), 'utf8')) } catch {}
      Object.assign(mcp, { ...raw, ...mcp, n8n: { url: n.n8nUrl.trim(), api_key: n.n8nKey } })
      if (persistSecrets) await saveMcpConfig(mcp, cwd)
    }
    const { workflows } = await inquirer.prompt([{ type: 'input', name: 'workflows', message: 'IDs workflows (coma):', default: (preset.workflows ?? []).join(','), validate: v => v.split(',').map(s => s.trim()).filter(Boolean).length > 0 || 'Al menos un workflow' }])
    target.workflows = workflows.split(',').map(w => w.trim()).filter(Boolean)
    // Globals = unión de todos los targets n8n (sin el preset en edición + el nuevo)
    const others = (harness.deploy?.targets ?? []).filter(t => t.adapter === 'n8n' && !(preset.name && t.name === preset.name))
    const union = [...new Set([...others.flatMap(t => t.workflows ?? []), ...target.workflows])]
    harness.integrations = harness.integrations ?? { n8n: { enabled: false, workflows: [] } }
    harness.integrations.n8n = harness.integrations.n8n ?? { enabled: false, workflows: [] }
    harness.integrations.n8n.enabled = true
    harness.integrations.n8n.workflows = union
  }
  return target
}

const healthValidate = v => v.trim() === '' || (() => { try { const u = new URL(v.trim()); return ['http:', 'https:'].includes(u.protocol) || 'URL http(s) válida' } catch { return 'URL http(s) válida' } })()

function printTargets(targets) {
  if (!targets.length) { console.log(chalk.yellow('  Sin targets configurados\n')); return }
  for (const t of targets) {
    const extra = t.adapter === 'n8n' ? ` workflows=${(t.workflows ?? []).join(',') || '-'}` : t.service ? ` service=${t.service}` : t.app_name ? ` app=${t.app_name}` : ''
    console.log(`  - ${chalk.cyan(t.name)} [${t.adapter}]` + (t.host ? ` ${t.user}@${t.host}:${t.path}` : '') + (t.branch ? ` branch=${t.branch}` : '') + (t.env ? ` env=${t.env}` : '') + extra)
  }
  console.log()
}

// ─── Capas: local por defecto, shared explícito ─────────────────────────────
// Los targets SSH contienen host/usuario/path: son de máquina, van a
// harness.config.local.json (no versionado). `--shared` fuerza escribirlos en
// harness.config.json para un destino común del proyecto.

function effectiveTargets(harness, local) {
  const localTargets = local?.deploy?.targets
  if (Array.isArray(localTargets) && localTargets.length > 0) return localTargets
  return harness.deploy?.targets ?? []
}

function syncN8nFrom(harness, targets) {
  const n8nTargets = (targets ?? []).filter(t => t.adapter === 'n8n')
  harness.integrations = harness.integrations ?? {}
  harness.integrations.n8n = harness.integrations.n8n ?? { enabled: false, workflows: [] }
  if (n8nTargets.length === 0) {
    harness.integrations.n8n.enabled = false
    harness.integrations.n8n.workflows = []
  } else {
    harness.integrations.n8n.enabled = true
    harness.integrations.n8n.workflows = [...new Set(n8nTargets.flatMap(t => t.workflows ?? []))]
  }
}

async function persistTargets(cwd, harness, local, targets, { shared = false } = {}) {
  harness.deploy = harness.deploy ?? { enabled: false, targets: [] }
  if (shared) {
    harness.deploy.targets = targets
  } else {
    local.deploy = local.deploy ?? {}
    // Un array vacío en local ocultaría los targets shared (los arrays se
    // reemplazan, no se fusionan). Si no quedan locales, se elimina la clave.
    if (targets.length > 0) local.deploy.targets = targets
    else delete local.deploy.targets
  }
  // `enabled` es política del proyecto: siempre shared.
  harness.deploy.enabled = targets.length > 0
  syncN8nFrom(harness, targets)
  await saveHarnessConfig(harness, cwd)
  if (!shared) await saveLocalConfig(local, cwd)
}

export async function deployConfigCommand(options) {
  const cwd = process.cwd()
  const restored = await restoreCurrentBranchStash(cwd).catch(() => null)
  if (restored?.restored) console.log(chalk.gray('  [git] trabajo pendiente de esta rama restaurado desde stash\n'))
  const harness = await loadHarnessConfig(cwd, { mergeLocal: false })
  const local = await loadLocalConfig(cwd).catch(() => null) ?? {}
  let mcp = {}
  try { mcp = await loadMcpConfig(cwd) } catch {}
  harness.deploy = harness.deploy ?? { enabled: false, targets: [] }
  local.deploy = local.deploy ?? {}
  const sharedTargets = harness.deploy.targets ?? []
  const localTargets = local.deploy.targets ?? []
  const targets = effectiveTargets(harness, local)
  const layerLabel = localTargets.length ? 'local' : 'shared'

  if ([options.list, options.add, options.remove, options.disable].filter(Boolean).length > 1) {
    console.log(chalk.red('  Flags excluyentes: usa solo uno de --list / --add / --remove / --disable\n'))
    process.exit(1)
  }

  if (options.list) {
    printTargets(targets)
    if (targets.length) console.log(chalk.gray(`  layer: ${layerLabel}\n`))
    return
  }

  // A-09: marcar deploy como "no aplica" sin borrar targets ni editar JSON a
  // mano. `--add` vuelve a activarlo.
  if (options.disable) {
    harness.deploy.enabled = false
    await saveHarnessConfig(harness, cwd)
    console.log(chalk.green('  ✓ deploy marcado como no aplica (enabled=false)\n'))
    return
  }

  const removeTarget = async (name) => {
    const rmName = String(name).trim()
    const next = targets.filter(t => t.name !== rmName)
    if (next.length === targets.length) {
      console.log(chalk.red(`  Target "${rmName}" no existe\n`))
      return false
    }
    // Se quita de ambas capas para que no reaparezca si se borra la local.
    if (localTargets.length > 0) {
      const nextLocal = localTargets.filter(t => t.name !== rmName)
      if (nextLocal.length > 0) local.deploy.targets = nextLocal
      else delete local.deploy.targets
    }
    if (sharedTargets.length > 0) harness.deploy.targets = sharedTargets.filter(t => t.name !== rmName)
    harness.deploy.enabled = next.length > 0
    syncN8nFrom(harness, next)
    await saveHarnessConfig(harness, cwd)
    if (localTargets.length > 0) await saveLocalConfig(local, cwd)
    console.log(chalk.green(`  ✓ Target "${rmName}" eliminado\n`))
    return true
  }

  if (options.remove) {
    const ok = await removeTarget(options.remove)
    if (!ok) process.exit(1)
    return
  }

  if (!process.stdin.isTTY && (options.add || (!options.list && !options.remove))) {
    console.log(chalk.red('  deploy-config interactivo requiere menú. Usa --list / --remove <nombre> en CI.\n'))
    process.exit(1)
  }

  if (options.add) {
    const t = await promptTarget(mcp, { ...harness, deploy: { ...harness.deploy, targets } }, cwd)
    if (targets.some(x => x.name === t.name)) { console.log(chalk.red(`  Ya existe un target "${t.name}"\n`)); process.exit(1) }
    const shared = options.shared === true
    if (shared && localTargets.length > 0) {
      console.log(chalk.yellow(
        '  ⚠ Hay targets en harness.config.local.json: el overlay local sigue mandando. ' +
        'Elimina/localiza los targets locales para ver los shared.\n'
      ))
    }
    const next = shared ? [...sharedTargets, t] : [...targets, t]
    await persistTargets(cwd, harness, local, next, { shared })
    console.log(chalk.green(`  ✓ Target "${t.name}" añadido (${shared ? 'shared' : 'local'})\n`))
    return
  }

  // Interactivo: listar + menú
  printTargets(targets)
  const { action } = await inquirer.prompt([{
    type: 'list', name: 'action', message: 'Configuración de deploy:',
    choices: [
      { name: 'Añadir target', value: 'add' },
      { name: 'Editar target', value: 'edit' },
      { name: 'Eliminar target', value: 'remove' },
      { name: 'Salir', value: 'exit' },
    ],
  }])
  if (action === 'exit') return
  if (action === 'add') {
    const t = await promptTarget(mcp, { ...harness, deploy: { ...harness.deploy, targets } }, cwd)
    if (targets.some(x => x.name === t.name)) { console.log(chalk.red(`  Ya existe un target "${t.name}"\n`)); process.exit(1) }
    const shared = options.shared === true
    const next = shared ? [...sharedTargets, t] : [...targets, t]
    await persistTargets(cwd, harness, local, next, { shared })
    console.log(chalk.green(`  ✓ Target "${t.name}" añadido (${shared ? 'shared' : 'local'})\n`))
    return
  }
  if (!targets.length) { console.log(chalk.yellow('  Nada que editar\n')); return }
  const { name } = await inquirer.prompt([{
    type: 'list', name: 'name', message: 'Target:',
    choices: targets.map(t => ({ name: `${t.name} [${t.adapter}]`, value: t.name })),
  }])
  if (action === 'remove') {
    const ok = await removeTarget(name)
    if (!ok) process.exit(1)
    return
  }

  const inLocal = localTargets.some(t => t.name === name)
  const layerTargets = inLocal ? localTargets : sharedTargets
  const idx = layerTargets.findIndex(t => t.name === name)
  const updated = await promptTarget(mcp, { ...harness, deploy: { ...harness.deploy, targets } }, cwd, layerTargets[idx], { lockAdapter: true })
  if (updated.name !== name && targets.some(t => t.name === updated.name)) {
    console.log(chalk.red(`  Ya existe un target "${updated.name}"\n`))
    process.exit(1)
  }
  if (inLocal) {
    local.deploy.targets = localTargets.map(t => t.name === name ? updated : t)
    await persistTargets(cwd, harness, local, local.deploy.targets, { shared: false })
  } else {
    harness.deploy.targets = sharedTargets.map(t => t.name === name ? updated : t)
    await persistTargets(cwd, harness, local, harness.deploy.targets, { shared: true })
  }
  console.log(chalk.green(`  ✓ Target "${updated.name}" actualizado (${inLocal ? 'local' : 'shared'})\n`))
}

