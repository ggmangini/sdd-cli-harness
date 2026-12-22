import chalk from 'chalk'
import { spawn } from 'child_process'
import { registerChild, unregisterChild, killProcessTree } from '../../utils/process.js'

function runCLI(bin, args, cwd, timeoutMs = 300000) {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { cwd, stdio: 'inherit', detached: process.platform !== 'win32' })
    registerChild(proc, { kind: 'deploy', bin })
    const timer = setTimeout(() => { killProcessTree(proc); reject(new Error(`${bin} timeout`)) }, timeoutMs)
    proc.on('error', err => {
      clearTimeout(timer)
      unregisterChild(proc)
      reject(new Error(`${bin} no disponible o no autenticado (az login): ${err.message}`))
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
  for (const f of ['app_name', 'resource_group']) {
    if (!target[f]) throw new Error(`Target "${target.name}" sin campo requerido: ${f}`)
  }
  // Requiere integración GitHub configurada en el Web App (Deployment Center).
  const args = ['webapp', 'deployment', 'source', 'sync',
    '--name', target.app_name, '--resource-group', target.resource_group]
  if (target.slot) args.push('--slot', target.slot)
  await runCLI('az', args, cwd)
  console.log(chalk.gray('  [azure] deploy completado'))
}

export async function rollback(target, tag, cwd, mcp) {
  if (!/^[A-Za-z0-9._\/-]+$/.test(tag)) throw new Error(`tag inválido: "${tag}"`)
  for (const f of ['app_name', 'resource_group']) {
    if (!target[f]) throw new Error(`Target "${target.name}" sin campo requerido: ${f}`)
  }
  // Sin historial de builds en el CLI: re-sync + aviso para slot swap manual si usan staging.
  console.log(chalk.yellow(`  [azure] rollback a ${tag}: re-sincronizando fuente; si usas slots, haz swap a la versión ${tag} en portal o con --slot`))
  const args = ['webapp', 'deployment', 'source', 'sync',
    '--name', target.app_name, '--resource-group', target.resource_group]
  await runCLI('az', args, cwd)
  console.log(chalk.gray(`  [azure] rollback a ${tag} solicitado`))
}
