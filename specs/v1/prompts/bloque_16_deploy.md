# Bloque 16 — Deploy Adapters

Lee: specs/v1/requirements.md R20, specs/v1/design.md D16.

## Dependencias
```bash
npm install node-ssh
```

## Estructura a crear

```
src/deploy/
  index.js
  adapters/
    root.js
    panel.js
    restricted.js
    n8n.js
    gcp.js
    aws.js
    azure.js
src/commands/
  deploy.js
  rollback.js
```

## src/deploy/index.js

```js
import chalk from 'chalk'
import ora from 'ora'
import { loadConfig } from '../config/loader.js'

const ADAPTER_MAP = {
  root:       () => import('./adapters/root.js'),
  panel:      () => import('./adapters/panel.js'),
  restricted: () => import('./adapters/restricted.js'),
  n8n:        () => import('./adapters/n8n.js'),
  gcp:        () => import('./adapters/gcp.js'),
  aws:        () => import('./adapters/aws.js'),
  azure:      () => import('./adapters/azure.js'),
}

export async function deployAll(env = 'prod', targetName = null, cwd = process.cwd()) {
  const { harness, mcp } = await loadConfig(cwd)
  let targets = harness.deploy?.targets ?? []
  if (!targets.length) throw new Error('No hay targets en harness.config.json deploy.targets')
  if (targetName) targets = targets.filter(t => t.name === targetName)
  if (!targets.length) throw new Error(`Target "${targetName}" no encontrado`)

  const results = []
  for (const target of targets) {
    const spinner = ora(`[${target.name}] ${target.adapter}...`).start()
    try {
      const mod = await ADAPTER_MAP[target.adapter]?.()
      if (!mod) throw new Error(`Adaptador desconocido: ${target.adapter}`)
      await mod.deploy(target, env, cwd, mcp)
      spinner.succeed(`[${target.name}] OK`)
      results.push({ name: target.name, status: 'ok' })
    } catch (err) {
      spinner.fail(`[${target.name}] FAILED: ${err.message}`)
      results.push({ name: target.name, status: 'error', error: err.message })
    }
  }
  return results
}

export async function rollbackAll(tag, targetName = null, cwd = process.cwd()) {
  const { harness, mcp } = await loadConfig(cwd)
  let targets = (harness.deploy?.targets ?? []).filter(t => t.adapter !== 'n8n')
  if (targetName) targets = targets.filter(t => t.name === targetName)

  for (const target of targets) {
    const spinner = ora(`[${target.name}] rollback → ${tag}...`).start()
    try {
      const mod = await ADAPTER_MAP[target.adapter]?.()
      if (!mod?.rollback) { spinner.warn(`[${target.name}] sin soporte rollback`); continue }
      await mod.rollback(target, tag, cwd, mcp)
      spinner.succeed(`[${target.name}] rollback OK`)
    } catch (err) {
      spinner.fail(`[${target.name}] FAILED: ${err.message}`)
    }
  }
}
```

## src/deploy/adapters/root.js

```js
import { NodeSSH } from 'node-ssh'

async function connect(target, mcp) {
  const ssh = new NodeSSH()
  await ssh.connect({
    host: target.host,
    username: target.user,
    privateKeyPath: mcp.deploy?.ssh_key ?? `${process.env.HOME}/.ssh/id_rsa`
  })
  return ssh
}

export async function deploy(target, env, cwd, mcp) {
  const ssh = await connect(target, mcp)
  await ssh.execCommand('git pull origin main', { cwd: target.path })
  const compose = target.compose_file ?? 'docker-compose.yml'
  const result = await ssh.execCommand(
    `docker compose -f ${compose} up -d --build`, { cwd: target.path }
  )
  if (result.code !== 0) throw new Error(result.stderr)
  ssh.dispose()
}

export async function rollback(target, tag, cwd, mcp) {
  const ssh = await connect(target, mcp)
  await ssh.execCommand(`git checkout ${tag}`, { cwd: target.path })
  await ssh.execCommand('docker compose up -d --build', { cwd: target.path })
  ssh.dispose()
}
```

## src/deploy/adapters/n8n.js

```js
import { activateWorkflowPermanently } from '../../qa/n8n.js'

export async function deploy(target, env, cwd, mcp) {
  for (const wfId of target.workflows ?? []) {
    await activateWorkflowPermanently(wfId, mcp)
  }
}
// Sin rollback para n8n — gestionar desde UI
```

## src/deploy/adapters/panel.js

```js
import { NodeSSH } from 'node-ssh'

export async function deploy(target, env, cwd, mcp) {
  // CloudPanel y similares exponen SSH
  const ssh = new NodeSSH()
  await ssh.connect({
    host: target.host, username: target.user,
    privateKeyPath: mcp.deploy?.ssh_key ?? `${process.env.HOME}/.ssh/id_rsa`
  })
  await ssh.execCommand('git pull origin main', { cwd: target.path })
  if (target.compose_file) {
    await ssh.execCommand(`docker compose -f ${target.compose_file} up -d --build`, { cwd: target.path })
  }
  ssh.dispose()
}
```

## src/deploy/adapters/restricted.js

```js
import { spawn } from 'child_process'
import { join } from 'path'

export async function deploy(target, env, cwd, mcp) {
  // Build primero
  const buildCmd = target.build_command ?? 'npm run build'
  await runCommand(buildCmd, cwd)

  // Rsync al servidor
  const source = join(cwd, target.build_dir ?? 'dist') + '/'
  const dest   = `${target.user}@${target.host}:${target.path}/`

  await runCommand(`rsync -avz --delete ${source} ${dest}`, cwd)

  // Verificar respuesta HTTP si hay URL
  if (target.health_url) {
    const res = await fetch(target.health_url)
    if (!res.ok) throw new Error(`Health check falló: ${res.status}`)
  }
}

function runCommand(cmd, cwd) {
  return new Promise((resolve, reject) => {
    const [bin, ...args] = cmd.split(' ')
    const proc = spawn(bin, args, { cwd, stdio: 'inherit', shell: true })
    proc.on('close', code => code === 0 ? resolve() : reject(new Error(`${cmd} falló con código ${code}`)))
  })
}
```

## src/deploy/adapters/gcp.js, aws.js, azure.js

Para cada uno, implementa el mismo contrato `deploy(target, env, cwd, mcp)`:

```js
// gcp.js
import { spawn } from 'child_process'
export async function deploy(target, env, cwd, mcp) {
  // Verifica gcloud disponible
  await runCLI('gcloud', ['--version'], 'gcloud CLI no disponible')
  await runCLI('gcloud', ['run', 'deploy', target.service, '--region', target.region, '--quiet'])
}

// aws.js
export async function deploy(target, env, cwd, mcp) {
  await runCLI('aws', ['--version'], 'AWS CLI no disponible')
  // ECS o EC2 según target.aws_type
}

// azure.js
export async function deploy(target, env, cwd, mcp) {
  await runCLI('az', ['--version'], 'Azure CLI no disponible')
}

function runCLI(bin, args, errorMsg) {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { stdio: 'pipe' })
    proc.on('close', code => code === 0 ? resolve() : reject(new Error(errorMsg ?? `${bin} falló`)))
  })
}
```

## src/commands/deploy.js y rollback.js

```js
// deploy.js
import { deployAll } from '../deploy/index.js'
import { loadConfig } from '../config/loader.js'
import { initJiraClient } from '../jira/client.js'
import { transition as jiraTransition } from '../jira/transitions.js'
import { getActive } from '../state/featureList.js'
import chalk from 'chalk'

export async function deployCommand(options) {
  const cwd = process.cwd()
  const { harness, mcp } = await loadConfig(cwd)
  initJiraClient(mcp)
  const env = options.env ?? 'prod'

  console.log(chalk.cyan(`\n── harness deploy [${env}] ──────────────────────────\n`))

  const results = await deployAll(env, options.target, cwd)

  const allOk = results.every(r => r.status === 'ok')
  if (allOk) {
    console.log(chalk.green('\n✓ Todos los targets desplegados exitosamente\n'))
    // Comentar en Jira si hay feature activa
    const active = await getActive(cwd)
    if (active) {
      const tag = `v${JSON.parse(await import('fs').then(fs => fs.promises.readFile('package.json','utf8'))).version}`
      await jiraTransition(active.jira_id, 'done', `Deploy ${tag} completado en ${env}`, cwd)
    }
  } else {
    console.log(chalk.red('\n✗ Algunos targets fallaron. Revisa los errores.\n'))
    process.exit(1)
  }
}
```

```js
// rollback.js
import { rollbackAll } from '../deploy/index.js'
import { loadConfig } from '../config/loader.js'
import { initJiraClient, addComment } from '../jira/client.js'
import { getActive } from '../state/featureList.js'
import chalk from 'chalk'

export async function rollbackCommand(tag, options) {
  const cwd = process.cwd()
  const { mcp } = await loadConfig(cwd)
  initJiraClient(mcp)

  console.log(chalk.yellow(`\n── harness rollback ${tag} ──────────────────────────\n`))
  await rollbackAll(tag, options.target, cwd)

  const active = await getActive(cwd)
  if (active) await addComment(active.jira_id, `[harness] Rollback a ${tag} ejecutado`)
  console.log(chalk.green(`\n✓ Rollback a ${tag} completado\n`))
}
```

Registra en bin/harness.js:
```js
program
  .command('deploy')
  .description('Desplegar a producción via el adaptador configurado')
  .option('--env <ambiente>', 'Ambiente destino', 'prod')
  .option('--target <nombre>', 'Target específico del config')
  .action(deployCommand)

program
  .command('rollback <tag>')
  .description('Revertir al tag de versión especificado')
  .option('--target <nombre>', 'Target específico del config')
  .action(rollbackCommand)
```

## Actualizar wizard de harness init

Al final del wizard, añadir sección de deployment:

```js
async function wizardDeployment(harness, mcp, cwd) {
  const { hasTargets } = await inquirer.prompt([{
    type: 'confirm', name: 'hasTargets',
    message: '¿Configurar deployment ahora?', default: false
  }])
  if (!hasTargets) return

  const targets = []
  let addMore = true

  while (addMore) {
    const target = await configureTarget(mcp)
    targets.push(target)
    const { more } = await inquirer.prompt([{
      type: 'confirm', name: 'more', message: '¿Añadir otro target?', default: false
    }])
    addMore = more
  }

  harness.deploy = { targets }

  // Verificar CLIs de cloud
  await verifyCloudCLIs(targets)
}
```

## Verificación

```bash
node --input-type=module << 'EOF'
import './src/deploy/index.js'
import './src/deploy/adapters/root.js'
import './src/deploy/adapters/n8n.js'
import './src/deploy/adapters/panel.js'
import './src/deploy/adapters/restricted.js'
import './src/deploy/adapters/gcp.js'
import './src/deploy/adapters/aws.js'
import './src/deploy/adapters/azure.js'
import './src/commands/deploy.js'
import './src/commands/rollback.js'
console.log('Bloque 16 — Deploy módulos cargan sin errores ✓')
EOF
```
