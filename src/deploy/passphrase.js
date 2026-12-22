import inquirer from 'inquirer'
import fsExtra from 'fs-extra'
import chalk from 'chalk'
import { statSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { saveMcpConfig } from '../config/loader.js'

// Pide la passphrase solo si la llave existe, es un archivo y aún no hay
// una configurada. La guarda en mcp.config.json (no se commitea), nunca
// en harness.config.json. keyPath puede ser '' (usa ~/.ssh/id_rsa).
// Si la ruta es un directorio lanza error claro en vez del EISDIR crudo.
export async function maybePromptSshPassphrase(keyPath, mcp, cwd, { persist = true } = {}) {
  const resolved = keyPath?.trim() || join(homedir(), '.ssh', 'id_rsa')
  let st = null
  try {
    st = statSync(resolved)
  } catch {
    return // no existe en esta máquina: se validará al desplegar
  }
  if (!st.isFile()) {
    throw new Error(`ssh_key es un directorio, debe apuntar al archivo de la llave privada: ${resolved}`)
  }
  if (mcp.deploy?.passphrase) return // ya configurada
  const { hasPass } = await inquirer.prompt([{
    type: 'confirm', name: 'hasPass',
    message: `¿La llave ${resolved} tiene passphrase?`, default: false,
  }])
  if (!hasPass) return
  const { passphrase } = await inquirer.prompt([{
    type: 'password', name: 'passphrase',
    message: 'Passphrase de la llave SSH:', mask: '*',
    validate: v => v.length > 0 || 'Requerido',
  }])
  let raw = {}
  try {
    raw = JSON.parse(await fsExtra.readFile(join(cwd, 'mcp.config.json'), 'utf8'))
  } catch {}
  const merged = { ...raw, ...mcp, deploy: { ...(raw.deploy ?? {}), ...(mcp.deploy ?? {}), passphrase } }
  if (persist) await saveMcpConfig(merged, cwd)
  Object.assign(mcp, merged)
  if (persist) console.log(chalk.gray('  Passphrase guardada en mcp.config.json (no se commitea)\n'))
}

// Pide el password SSH como respaldo (permite al CLI autorizar tu llave
// solo en el primer deploy). Se guarda en mcp.config.json, nunca en el target.
export async function maybePromptSshPassword(mcp, cwd, { persist = true } = {}) {
  if (mcp.deploy?.password) return // ya configurado
  const { want } = await inquirer.prompt([{
    type: 'confirm', name: 'want',
    message: '¿Agregar password SSH como respaldo? (el CLI autoriza tu llave solo en el primer deploy)',
    default: false,
  }])
  if (!want) return
  const { password } = await inquirer.prompt([{
    type: 'password', name: 'password',
    message: 'Password SSH:', mask: '*',
    validate: v => v.length > 0 || 'Requerido',
  }])
  let raw = {}
  try {
    raw = JSON.parse(await fsExtra.readFile(join(cwd, 'mcp.config.json'), 'utf8'))
  } catch {}
  const merged = { ...raw, ...mcp, deploy: { ...(raw.deploy ?? {}), ...(mcp.deploy ?? {}), password } }
  if (persist) await saveMcpConfig(merged, cwd)
  Object.assign(mcp, merged)
  if (persist) console.log(chalk.gray('  Password guardado en mcp.config.json (no se commitea)\n'))
}
