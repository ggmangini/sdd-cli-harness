import chalk from 'chalk'
import ora from 'ora'
import { loadHarnessConfig, loadMcpConfig } from '../config/loader.js'
import { sshDebug } from './adapters/root.js'
import { preflightTarget, preflightSummary, printTargetDetails, printChecks } from './preflight.js'

const ADAPTERS = {
  root:       () => import('./adapters/root.js'),
  panel:      () => import('./adapters/panel.js'),
  restricted: () => import('./adapters/restricted.js'),
  n8n:        () => import('./adapters/n8n.js'),
  gcp:        () => import('./adapters/gcp.js'),
  aws:        () => import('./adapters/aws.js'),
  azure:      () => import('./adapters/azure.js'),
}

export async function deployAll(env = 'prod', targetName = null, cwd = process.cwd(), opts = {}) {
  const harness = await loadHarnessConfig(cwd)
  let mcp = {}
  try { mcp = await loadMcpConfig(cwd) } catch {}
  if (opts.verbose) sshDebug.verbose = true
  if (harness.deploy?.enabled === false) {
    throw new Error(
      'deploy.enabled=false en harness.config.json: deploy está marcado como no aplica. ' +
      'Actívalo con `harness deploy-config --add` o quita `deploy.enabled`.'
    )
  }
  let targets = harness.deploy?.targets ?? []
  if (!targets.length) {
    throw new Error(
      'No hay targets en harness.config.json → deploy.targets. ' +
      'Configúralos con `harness deploy-config --add`. ' +
      'Si ya existían, revisa `git stash list`: el CLI guarda el árbol sucio antes de cambiar de rama y puede haberlos stasheado.'
    )
  }
  // --env ahora sí filtra: targets con campo env distinto se omiten
  const byEnv = targets.filter(t => !t.env || t.env === env)
  if (!byEnv.length) throw new Error(`Sin targets para env "${env}" (revisa target.env)`)
  targets = byEnv
  if (targetName) targets = targets.filter(t => t.name === targetName)
  if (!targets.length) throw new Error(`Target "${targetName}" no encontrado para env "${env}"`)

  const results = []
  for (const target of targets) {
    const loader = ADAPTERS[target.adapter]
    if (!loader) {
      console.log(chalk.red(`[dry-run] [${target.name}] adaptador desconocido: ${target.adapter}`))
      results.push({ name: target.name, status: 'error', error: `Adaptador desconocido: ${target.adapter}` })
      continue
    }
    if (opts.dryRun) {
      // Dry-run real: valida precondiciones (SSH, repo/VPS, GitHub, docker,
      // health) en solo-lectura y falla con exit ≠ 0 si algo impediría el
      // deploy. Antes imprimía una línea y el fallo aparecía ya deployando.
      console.log(chalk.cyan(`\n[preflight] ${target.name} (${target.adapter}) → ${env}`))
      printTargetDetails(target, env)
      console.log()
      let checks = []
      try {
        checks = await preflightTarget(target, env, cwd, mcp, harness, opts)
      } catch (err) {
        checks = [{ status: 'fail', label: 'preflight', detail: err.message }]
      }
      printChecks(checks)
      const sum = preflightSummary(checks)
      if (!sum.ok) console.log(chalk.red(`\n  ✗ preflight falló: ${sum.fails.length} check(s)`))
      else if (sum.warns.length) console.log(chalk.yellow(`\n  ! preflight OK con ${sum.warns.length} aviso(s)`))
      else console.log(chalk.green('\n  ✓ preflight OK'))
      results.push(sum.ok
        ? { name: target.name, status: 'ok', warning: sum.warning || undefined }
        : { name: target.name, status: 'error', error: sum.error })
      continue
    }
    const spinner = ora(`[${target.name}] ${target.adapter}...`).start()
    try {
      const loader = ADAPTERS[target.adapter]
      if (!loader) throw new Error(`Adaptador desconocido: ${target.adapter}`)
      const mod = await loader()
      await mod.deploy(target, env, cwd, mcp, harness)
      spinner.succeed(`[${target.name}] OK`)
      results.push({ name: target.name, status: 'ok' })
    } catch (err) {
      spinner.fail(`[${target.name}] FAILED: ${err.message}`)
      if (opts.verbose && err?.stack) console.log(chalk.red(`  [${target.name}] stack:\n${err.stack}`))
      results.push({ name: target.name, status: 'error', error: err.message })
    }
  }
  return results
}

// Puro: el rollback de código no revierte migraciones/datos. Si el target los
// necesita, el humano debe confirmarlo explícitamente o indicar un backup.
export function rollbackRestoreDecision(target = {}, opts = {}) {
  if (target.requires_data_restore !== true) {
    return { ok: true, mode: 'not-required' }
  }
  if (opts.restoreConfirmed === true) {
    return { ok: true, mode: 'confirmed' }
  }
  const backup = String(opts.backup ?? '').trim()
  if (backup) return { ok: true, mode: 'backup', backup }
  return {
    ok: false,
    mode: 'missing',
    error:
      `el target ${target.name ?? '(sin nombre)'} requiere restore de datos; ` +
      `pasa --restore-confirmed o --backup <id>`,
  }
}

export async function rollbackAll(tag, targetName = null, cwd = process.cwd(), opts = {}) {
  if (!tag || !/^[A-Za-z0-9._\/-]+$/.test(tag)) throw new Error(`tag inválido: "${tag}"`)
  const harness = await loadHarnessConfig(cwd)
  let mcp = {}
  try { mcp = await loadMcpConfig(cwd) } catch {}
  if (opts.verbose) sshDebug.verbose = true
  let targets = (harness.deploy?.targets ?? []).filter(t => t.adapter !== 'n8n')
  if (targetName) targets = targets.filter(t => t.name === targetName)
  if (!targets.length) {
    return [{ name: targetName ?? '(todos)', status: 'skipped', error: 'Sin targets (¿filtro --target sin match o solo targets n8n?)' }]
  }

  const results = []
  for (const target of targets) {
    const spinner = ora(`[${target.name}] rollback → ${tag}...`).start()
    const restore = rollbackRestoreDecision(target, opts)
    if (!restore.ok) {
      spinner.fail(`[${target.name}] ${restore.error}`)
      results.push({ name: target.name, status: 'error', error: restore.error })
      continue
    }
    try {
      const loader = ADAPTERS[target.adapter]
      if (!loader) { spinner.warn(`[${target.name}] adaptador desconocido`); results.push({ name: target.name, status: 'skipped', error: 'adaptador desconocido' }); continue }
      const mod = await loader()
      if (!mod.rollback) { spinner.warn(`[${target.name}] sin soporte rollback`); results.push({ name: target.name, status: 'skipped', error: 'sin soporte rollback' }); continue }
      await mod.rollback(target, tag, cwd, mcp, harness)
      spinner.succeed(`[${target.name}] rollback OK`)
      results.push({ name: target.name, status: 'ok' })
    } catch (err) {
      spinner.fail(`[${target.name}] FAILED: ${err.message}`)
      if (opts.verbose && err?.stack) console.log(chalk.red(`  [${target.name}] stack:\n${err.stack}`))
      results.push({ name: target.name, status: 'error', error: err.message })
    }
  }
  return results
}
