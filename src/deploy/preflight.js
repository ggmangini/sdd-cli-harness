import chalk from 'chalk'
import { statSync } from 'fs'
import { parseGitHubRepo, checkGitHubRepoAccess, resolveSshKey, DEFAULT_PROD_EXCLUDES } from './adapters/root.js'

// ─── Preflight de deploy (dry-run real) ─────────────────────────────────────
// El dry-run anterior imprimía una línea y no validaba NADA: un token de
// GitHub vencido o un VPS inalcanzable se descubrían recién en el deploy real,
// después de haber tocado el servidor. Este módulo valida precondiciones en
// modo solo-lectura y devuelve checks con estado ok|warn|fail|skip.

const STATUS_ICON = { ok: () => chalk.green('✓'), warn: () => chalk.yellow('!'), fail: () => chalk.red('✗'), skip: () => chalk.gray('-') }
const STATUS_COLOR = { ok: chalk.green, warn: chalk.yellow, fail: chalk.red, skip: chalk.gray }

function check(status, label, detail = '') {
  return { status, label, detail }
}

// ─── Detalle del target (lo que el dry-run debe mostrar) ─────────────────────

export function printTargetDetails(target, env) {
  const rows = []
  const push = (k, v) => { if (v !== undefined && v !== null && v !== '') rows.push([k, String(v)]) }
  push('adapter', target.adapter)
  push('env', target.env ?? env)
  if (target.host) push('destino', `${target.user ?? '-'}@${target.host}:${target.port ?? 22}`)
  push('path', target.path ?? target.service ?? target.app_name)
  push('branch', target.branch)
  push('repo', target.repo)
  push('compose_file', target.compose_file ?? (target.adapter === 'root' || target.adapter === 'panel' ? '(autodetectar)' : undefined))
  push('build', [target.build_command, target.build_dir].filter(Boolean).join(' → '))
  push('health_url', target.health_url)
  push('ssh_key', target.ssh_key ?? '(mcp.config.json / ~/.ssh/id_rsa)')
  push('region', [target.region, target.cluster, target.service, target.project, target.resource_group, target.slot].filter(Boolean).join(' / '))
  const extra = target.deploy_excludes ?? []
  const excludes = [...new Set([...DEFAULT_PROD_EXCLUDES, ...extra])]
  if (excludes.length) push('excluye de prod', `${excludes.length} rutas (${excludes.join(', ')})`)
  const w = Math.max(...rows.map(([k]) => k.length), 0)
  for (const [k, v] of rows) {
    console.log(`  ${chalk.gray(k.padEnd(w))}  ${v}`)
  }
}

export function printChecks(checks) {
  const w = Math.max(...checks.map(c => c.label.length), 0)
  for (const c of checks) {
    const icon = (STATUS_ICON[c.status] ?? STATUS_ICON.warn)()
    const color = STATUS_COLOR[c.status] ?? chalk.gray
    console.log(`  ${icon} ${chalk.gray(c.label.padEnd(w))}  ${color(c.detail || '')}`)
  }
}

// ─── Checks genéricos (todos los adaptadores) ───────────────────────────────

async function generalChecks(target, env, cwd, mcp, harness, opts) {
  const checks = []

  // 1. Campos mínimos por adaptador
  const remotes = ['root', 'panel', 'restricted']
  const required = remotes.includes(target.adapter) ? ['host', 'user', 'path'] : []
  const missing = required.filter(f => !target[f])
  checks.push(missing.length
    ? check('fail', 'config', `faltan campos: ${missing.join(', ')}`)
    : check('ok', 'config', 'campos requeridos presentes'))

  // 2. Env coherente (el filtro ya se aplicó, esto detecta typos del usuario)
  if (target.env && target.env !== env) {
    checks.push(check('fail', 'env', `target.env=${target.env} pero se pidió --env ${env}`))
  }

  // 3. Llave SSH local (falla temprano lo que en deploy tarda 15s en reventar)
  if (remotes.includes(target.adapter) && !mcp.deploy?.password) {
    try {
      const key = resolveSshKey(target, mcp)
      const st = statSync(key)
      checks.push(st.isFile()
        ? check('ok', 'ssh_key', key)
        : check('fail', 'ssh_key', `es un directorio, debe ser la llave PRIVADA: ${key}`))
    } catch {
      checks.push(check('fail', 'ssh_key', `no existe: ${resolveSshKey(target, mcp)}`))
    }
  } else if (mcp.deploy?.password) {
    checks.push(check('ok', 'ssh_key', 'password configurado (mcp.config.json)'))
  }

  // 4. GitHub: token + repo (el 401/404 se distingue, no se adivina)
  if (opts.offline) {
    checks.push(check('skip', 'github', 'omitido (--offline)'))
    checks.push(check('warn', 'offline', 'solo validación local: SSH, GitHub y health NO fueron verificados'))
  } else {
    const parsed = parseGitHubRepo(target, harness)
    if (!parsed) {
      checks.push(check('fail', 'github', 'sin owner/repo: configura target.repo o project.github_repo'))
    } else {
      const gh = await checkGitHubRepoAccess(mcp, harness, target)
      checks.push(check(gh.status, 'github', gh.detail))
    }
  }

  return checks
}

// ─── Orquestador ────────────────────────────────────────────────────────────

const ADAPTER_CHECKERS = {
  root:       () => import('./adapters/root.js'),
  panel:      () => import('./adapters/root.js'),
  restricted: () => import('./adapters/restricted.js'),
}

export async function preflightTarget(target, env, cwd, mcp, harness, opts = {}) {
  const checks = await generalChecks(target, env, cwd, mcp, harness, opts)
  const loader = ADAPTER_CHECKERS[target.adapter]
  if (!loader) {
    checks.push(check('skip', 'adapter', `sin preflight específico para "${target.adapter}"`))
  } else {
    try {
      const mod = await loader()
      if (typeof mod.preflight === 'function') {
        checks.push(...await mod.preflight(target, env, cwd, mcp, harness, opts))
      } else {
        checks.push(check('skip', 'adapter', `"${target.adapter}" no implementa preflight`))
      }
    } catch (err) {
      checks.push(check('fail', 'adapter', err.message))
    }
  }
  return checks
}

export function preflightSummary(checks) {
  const fails = checks.filter(c => c.status === 'fail')
  const warns = checks.filter(c => c.status === 'warn')
  return {
    ok: fails.length === 0,
    fails,
    warns,
    error: fails.map(c => `${c.label}: ${c.detail}`).join('; '),
    warning: warns.map(c => `${c.label}: ${c.detail}`).join('; '),
  }
}
