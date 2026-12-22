import chalk from 'chalk'
import { spawn } from 'child_process'
import { statSync } from 'fs'
import { join } from 'path'
import { healthCheck } from './root.js'
import { registerChild, unregisterChild, killProcessTree } from '../../utils/process.js'

function shQuote(s) {
  return `'` + String(s).replace(/'/g, `'\\''`) + `'`
}

function probe(cmd, args) {
  return new Promise(resolve => {
    const proc = spawn(cmd, args, { stdio: 'ignore' })
    registerChild(proc, { kind: 'deploy-probe', bin: cmd })
    proc.on('error', () => { unregisterChild(proc); resolve(false) })
    proc.on('close', code => { unregisterChild(proc); resolve(code === 0) })
  })
}

// Preflight read-only: en hosting compartido lo que rompe es el entorno local
// (sin sh/rsync en Windows puro) y el build que nunca corrió.
export async function preflight(target, env, cwd) {
  const checks = []
  const add = (status, label, detail = '') => checks.push({ status, label, detail })
  add(await probe('sh', ['-c', 'true']) ? 'ok' : 'fail', 'sh', 'intérprete sh disponible (usa WSL o Git Bash)')
  add(await probe('rsync', ['--version']) ? 'ok' : 'fail', 'rsync', 'rsync disponible en PATH')
  const dir = join(cwd, target.build_dir ?? 'dist')
  let hasDir = false
  try { hasDir = statSync(dir).isDirectory() } catch {}
  add(hasDir ? 'ok' : 'warn', 'build_dir', hasDir ? dir : `${dir} no existe (se genera con build_command)`)
  add(target.build_command ? 'ok' : 'warn', 'build', target.build_command || 'sin build_command: se sube build_dir tal cual')
  return checks
}

function runCmd(cmd, cwd, timeoutMs = 300000) {
  return new Promise((resolve, reject) => {
    const proc = spawn('sh', ['-c', cmd], {
      cwd,
      stdio: 'inherit',
      detached: process.platform !== 'win32',
    })
    registerChild(proc, { kind: 'deploy', cmd })
    // sh/rsync no existen en Windows puro → ENOENT crasheaba sin handler
    const timer = setTimeout(() => { killProcessTree(proc); reject(new Error(`Timeout ${timeoutMs}ms: ${cmd}`)) }, timeoutMs)
    proc.on('error', () => {
      clearTimeout(timer)
      unregisterChild(proc)
      reject(new Error('sh no disponible en este sistema — usa WSL o Git Bash para este adaptador'))
    })
    proc.on('close', code => {
      clearTimeout(timer)
      unregisterChild(proc)
      if (code === 0) resolve()
      else reject(new Error(`Comando falló (código ${code}): ${cmd}`))
    })
  })
}

function rsyncArgs(target, src) {
  const portPart = target.port ? ` -p ${parseInt(target.port)}` : ''
  const keyPart = target.ssh_key ? ` -i ${shQuote(target.ssh_key)}` : ''
  const sshOpts = `ssh -o StrictHostKeyChecking=accept-new${portPart}${keyPart}`
  const dest = `${shQuote(`${target.user}@${target.host}`)}:${shQuote(target.path + '/')}`
  const excludes = (target.excludes ?? []).map(e => `--exclude=${shQuote(e)}`).join(' ')
  // --delete solo si prune:true (antes borraba .env/uploads por defecto)
  const del = target.prune ? '--delete' : ''
  return `rsync -avz ${del} ${excludes} -e ${shQuote(sshOpts)} ${shQuote(src)} ${dest}`
}

export async function deploy(target, env, cwd, mcp) {
  for (const f of ['host', 'user', 'path']) {
    if (!target[f]) throw new Error(`Target "${target.name}" sin campo requerido: ${f}`)
  }
  if (target.build_command) await runCmd(target.build_command, cwd)
  const src = join(cwd, target.build_dir ?? 'dist').replace(/\\/g, '/') + '/'
  await runCmd(rsyncArgs(target, src), cwd)
  await healthCheck(target.health_url, target.health_headers ?? {})
  console.log(chalk.gray('  [restricted] deploy completado'))
}

export async function rollback(target, tag, cwd, mcp) {
  if (!/^[A-Za-z0-9._\/-]+$/.test(tag)) throw new Error(`tag inválido: "${tag}"`)
  for (const f of ['host', 'user', 'path']) {
    if (!target[f]) throw new Error(`Target "${target.name}" sin campo requerido: ${f}`)
  }
  // Vuelve al tag en local, reconstruye y re-sube (no hay versionado en servidor)
  await runCmd(`git fetch --tags origin && git checkout ${shQuote(tag)}`, cwd)
  try {
    if (target.build_command) await runCmd(target.build_command, cwd)
    const src = join(cwd, target.build_dir ?? 'dist').replace(/\\/g, '/') + '/'
    await runCmd(rsyncArgs(target, src), cwd)
    await healthCheck(target.health_url, target.health_headers ?? {})
    console.log(chalk.gray(`  [restricted] rollback a ${tag} completado`))
  } finally {
    await runCmd(`git checkout -`, cwd).catch(() => {})
  }
}
