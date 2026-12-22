import inquirer from 'inquirer'
import chalk from 'chalk'

// ─── Editor genérico de credenciales/APIs (mcp.config.json) ──────────────────
// Permite a `init` y `setup` agregar/editar/eliminar secciones y campos
// (jira, github, n8n, stripe, supabase, etc.) sin hardcodear proveedores.
// Los valores nunca se imprimen completos si la clave parece secreta.

const SECRET_KEY_RE = /token|secret|password|passphrase|api[_-]?key|private[_-]?key|credential|auth/i

export function isSecretKey(key) {
  return SECRET_KEY_RE.test(String(key ?? ''))
}

export function maskSecretValue(key, value) {
  if (value === undefined || value === null || value === '') return '(vacío)'
  if (value && typeof value === 'object') return isSecretKey(key) ? '(configurado)' : '(objeto)'
  return isSecretKey(key) ? '(configurado)' : String(value)
}

// Solo secciones planas (jira, github, stripe, n8n, ...). Las secciones
// anidadas (p. ej. `servers` de servidores MCP) se gestionan en el wizard MCP
// y nunca se resumen ni editan acá para no exponer secretos anidados.
export function secretSections(mcp = {}) {
  return Object.entries(mcp ?? {})
    .filter(([, value]) => value && typeof value === 'object' && !Array.isArray(value))
    .filter(([, value]) => Object.values(value).every(v => v === null || typeof v !== 'object'))
    .map(([key]) => key)
}

export function summarizeMcpSecrets(mcp = {}) {
  const lines = []
  for (const section of secretSections(mcp)) {
    const value = mcp[section] ?? {}
    const fields = Object.keys(value)
    if (fields.length === 0) continue
    lines.push(`${section}: ${fields.map(k => `${k}=${maskSecretValue(k, value[k])}`).join(' · ')}`)
  }
  return lines
}

export function setSecretField(mcp = {}, section, key, value) {
  const next = structuredClone(mcp ?? {})
  const name = String(section ?? '').trim()
  const field = String(key ?? '').trim()
  if (!name || !field) throw new Error('sección y clave son obligatorias')
  if (!next[name] || typeof next[name] !== 'object' || Array.isArray(next[name])) next[name] = {}
  next[name][field] = value
  return next
}

export function deleteSecretField(mcp = {}, section, key) {
  const next = structuredClone(mcp ?? {})
  if (next?.[section] && typeof next[section] === 'object') delete next[section][key]
  return next
}

async function promptInput(message, defaultValue = '', validate = null) {
  const { value } = await inquirer.prompt([{
    type: 'input', name: 'value', message, default: defaultValue,
    validate: validate ?? undefined,
  }])
  return String(value ?? '').trim()
}

async function promptSecret(message) {
  const { value } = await inquirer.prompt([{
    type: 'password', name: 'value', message, mask: '*',
  }])
  return String(value ?? '')
}

async function promptConfirm(message, defaultValue = false) {
  const { value } = await inquirer.prompt([{
    type: 'confirm', name: 'value', message, default: defaultValue,
  }])
  return value === true
}

async function promptList(message, choices) {
  const { value } = await inquirer.prompt([{
    type: 'list', name: 'value', message, choices,
  }])
  return value
}

async function editSectionFields(mcp, section) {
  let current = mcp
  for (;;) {
    const values = current?.[section] && typeof current[section] === 'object' && !Array.isArray(current[section])
      ? current[section]
      : {}
    const keys = Object.keys(values)
    console.log(chalk.gray(`\n  ${section}:`))
    if (keys.length === 0) console.log(chalk.gray('    (sin campos)'))
    for (const key of keys) console.log(`    ${key}: ${maskSecretValue(key, values[key])}`)
    const action = await promptList(`Sección ${section}:`, [
      ...keys.map(key => ({ name: `Editar ${key}`, value: `edit:${key}` })),
      { name: 'Agregar/actualizar campo', value: 'add' },
      ...(keys.length > 0 ? [{ name: 'Eliminar campo', value: 'remove' }] : []),
      { name: 'Volver', value: 'back' },
    ])
    if (action === 'back') break
    if (action === 'add') {
      const key = await promptInput('Nombre del campo (ej. token, api_key, base_url):', '', value => {
        const v = String(value ?? '').trim()
        if (!v) return 'Requerido'
        if (!/^[A-Za-z0-9_-]+$/.test(v)) return 'Solo letras, números, _ y -'
        return true
      })
      const value = isSecretKey(key)
        ? await promptSecret(`Valor para ${key}:`)
        : await promptInput(`Valor para ${key}:`, '')
      if (!value) {
        console.log(chalk.yellow('  Valor vacío: no se modificó.\n'))
        continue
      }
      current = setSecretField(current, section, key, value)
      console.log(chalk.green(`  ✓ ${section}.${key} actualizado\n`))
      continue
    }
    if (action === 'remove') {
      const key = await promptList('Campo a eliminar:', keys)
      if (await promptConfirm(`¿Eliminar ${section}.${key}?`, false)) {
        current = deleteSecretField(current, section, key)
        console.log(chalk.green(`  ✓ ${section}.${key} eliminado\n`))
      }
      continue
    }
    if (String(action).startsWith('edit:')) {
      const key = String(action).slice(5)
      const existing = values[key]
      let value
      if (isSecretKey(key)) {
        value = await promptSecret(`Nuevo valor para ${key} (Enter = mantener):`)
        if (!value) {
          console.log(chalk.gray('  Sin cambios.\n'))
          continue
        }
      } else {
        value = await promptInput(`Nuevo valor para ${key}:`, String(existing ?? ''))
      }
      current = setSecretField(current, section, key, value)
      console.log(chalk.green(`  ✓ ${section}.${key} actualizado\n`))
    }
  }
  return current
}

export async function wizardMcpSecrets(mcp = {}, { askFirst = false } = {}) {
  let current = structuredClone(mcp ?? {})
  const before = JSON.stringify(current)
  if (askFirst) {
    const edit = await promptConfirm(
      '¿Editar credenciales/APIs en mcp.config.json (Jira, GitHub, n8n, otros)?',
      false
    )
    if (!edit) return { mcp: current, changed: false }
  }
  for (;;) {
    const sections = secretSections(current)
    console.log(chalk.cyan('\n── Credenciales / APIs (mcp.config.json) ────────────\n'))
    if (sections.length === 0) console.log(chalk.gray('  (sin secciones)'))
    for (const line of summarizeMcpSecrets(current)) console.log(chalk.gray(`  ${line}`))
    const action = await promptList('¿Qué sección editar?', [
      ...sections.map(section => ({ name: section, value: `sec:${section}` })),
      { name: 'Agregar sección nueva (ej. stripe, supabase, n8n, etc.)', value: 'add' },
      { name: 'Listo', value: 'done' },
    ])
    if (action === 'done') break
    if (action === 'add') {
      const name = await promptInput('Nombre de la sección:', '', value => {
        const v = String(value ?? '').trim()
        if (!v) return 'Requerido'
        if (!/^[A-Za-z0-9_-]+$/.test(v)) return 'Solo letras, números, _ y -'
        if (v === 'servers') return 'Los servidores MCP se editan en la sección de servidores MCP'
        if (Object.prototype.hasOwnProperty.call(current, v)) return 'La sección ya existe'
        return true
      })
      current = setSecretField(current, name, '_placeholder', '')
      delete current[name]._placeholder
      console.log(chalk.green(`  ✓ Sección ${name} creada\n`))
      continue
    }
    if (String(action).startsWith('sec:')) {
      const section = String(action).slice(4)
      current = await editSectionFields(current, section)
    }
  }
  return { mcp: current, changed: JSON.stringify(current) !== before }
}
