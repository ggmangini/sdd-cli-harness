import chalk from 'chalk'
import { spawn } from 'child_process'
import { registerChild, unregisterChild, killProcessTree } from '../../utils/process.js'

function runCLI(bin, args, cwd, timeoutMs = 300000) {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { cwd, stdio: 'inherit', detached: process.platform !== 'win32' })
    registerChild(proc, { kind: 'deploy', bin })
    const timer = setTimeout(() => { killProcessTree(proc); reject(new Error(`${bin} timeout ${timeoutMs}ms`)) }, timeoutMs)
    proc.on('error', err => {
      clearTimeout(timer)
      unregisterChild(proc)
      reject(new Error(`${bin} no disponible o no autenticado: ${err.message}`))
    })
    proc.on('close', code => {
      clearTimeout(timer)
      unregisterChild(proc)
      if (code === 0) resolve()
      else reject(new Error(`${bin} falló con código ${code}`))
    })
  })
}

function baseArgs(target) {
  const extra = []
  if (target.region) extra.push('--region', target.region)
  if (target.profile) extra.push('--profile', target.profile)
  return extra
}

export async function deploy(target, env, cwd, mcp) {
  for (const f of ['cluster', 'service']) {
    if (!target[f]) throw new Error(`Target "${target.name}" sin campo requerido: ${f}`)
  }
  // NOTA: la imagen debe estar ya pusheada por CI (docker buildx + push ECR).
  // Este comando solo fuerza el redeploy del servicio.
  const args = ['ecs', 'update-service',
    '--cluster', target.cluster, '--service', target.service,
    '--force-new-deployment', ...baseArgs(target)]
  await runCLI('aws', args, cwd)
  console.log(chalk.gray('  [aws] deploy completado (verifica el rollout en consola ECS)'))
}

export async function rollback(target, tag, cwd, mcp) {
  if (!/^[A-Za-z0-9._\/-]+$/.test(tag)) throw new Error(`tag inválido: "${tag}"`)
  for (const f of ['cluster', 'service']) {
    if (!target[f]) throw new Error(`Target "${target.name}" sin campo requerido: ${f}`)
  }
  if (!target.image) throw new Error('Rollback AWS requiere target.image (base sin tag): actualiza la task-definition a esa imagen y re-corre')
  const base = target.image.includes(':') ? target.image.split(':')[0] : target.image
  // ECS no permite set-image vía update-service: hay que registrar nueva task-definition.
  // No lo hacemos automático para no adivinar familia/revisión: guía explícita.
  throw new Error(`Rollback AWS manual: registra task-definition con ${base}:${tag} y ejecuta update-service (ver consola ECS)`)
}
