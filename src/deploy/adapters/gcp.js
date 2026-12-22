import chalk from 'chalk'
import { spawn } from 'child_process'
import { registerChild, unregisterChild, killProcessTree } from '../../utils/process.js'

function runCLI(bin, args, cwd, timeoutMs = 300000) {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { cwd, stdio: 'inherit', detached: process.platform !== 'win32' })
    registerChild(proc, { kind: 'deploy', bin })
    // Sin 'error' handler, un binario inexistente (ENOENT) crashea el proceso
    const timer = setTimeout(() => { killProcessTree(proc); reject(new Error(`${bin} timeout`)) }, timeoutMs)
    proc.on('error', err => {
      clearTimeout(timer)
      unregisterChild(proc)
      reject(new Error(`${bin} no disponible o no autenticado (gcloud auth login): ${err.message}`))
    })
    proc.on('close', code => {
      clearTimeout(timer)
      unregisterChild(proc)
      if (code === 0) resolve()
      else reject(new Error(`${bin} falló con código ${code}`))
    })
  })
}

export async function deploy(target, env, cwd, mcp) {
  if (!target.service) throw new Error(`Target "${target.name}" sin campo requerido: service`)
  const args = ['run', 'deploy', target.service,
    '--region', target.region ?? 'us-central1', '--quiet']
  if (target.project) args.push('--project', target.project)
  if (target.image) args.push('--image', target.image)
  else console.log(chalk.yellow('  [gcp] sin target.image: Cloud Run construye desde fuente local (revisa que sea lo esperado)'))
  await runCLI('gcloud', args, cwd)
  console.log(chalk.gray('  [gcp] deploy completado'))
}

export async function rollback(target, tag, cwd, mcp) {
  if (!/^[A-Za-z0-9._\/-]+$/.test(tag)) throw new Error(`tag inválido: "${tag}"`)
  if (!target.service) throw new Error(`Target "${target.name}" sin campo requerido: service`)
  if (!target.image) throw new Error('Rollback GCP requiere target.image (base sin tag)')
  const base = target.image.includes(':') ? target.image.split(':')[0] : target.image
  const args = ['run', 'deploy', target.service,
    '--region', target.region ?? 'us-central1',
    '--image', `${base}:${tag}`, '--quiet']
  if (target.project) args.push('--project', target.project)
  await runCLI('gcloud', args, cwd)
  console.log(chalk.gray(`  [gcp] rollback a ${tag} completado`))
}
