import inquirer from 'inquirer'
import chalk from 'chalk'
import { readProjectEnv } from '../config/envFile.js'

// ─── Wizard de servidores MCP (genérico para init/setup) ─────────────────────
// Permite agregar, editar (transporte, comando/url, tools, allow_write,
// timeout, env/headers) y eliminar servidores MCP declarados en
// `harness.config.json → mcp.servers`. Los valores de env/headers se guardan
// como secretos en `mcp.config.json` (`servers.<name>.<section>.<key>`) y en
// la config compartida queda solo la referencia `${mcp:...}`.

const NAME_RE = /^[A-Za-z0-9_-]+$/

export function validateMcpServerName(name) {
  const value = String(name ?? '').trim()
  if (!value) return 'Requerido'
  if (!NAME_RE.test(value)) return 'Solo letras, números, _ y -'
  return null
}

export function parseArgsInput(text) {
  const raw = String(text ?? '').trim()
  if (!raw) return []
  if (raw.startsWith('[')) {
    try {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed) && parsed.every(item => typeof item === 'string')) return parsed
    } catch { /* caer a parser simple */ }
  }
  const out = []
  let current = ''
  let quote = null
  for (const char of raw) {
    if (quote) {
      if (char === quote) quote = null
      else current += char
      continue
    }
    if (char === '"' || char === "'") { quote = char; continue }
    if (/\s/.test(char)) {
      if (current) { out.push(current); current = '' }
      continue
    }
    current += char
  }
  if (current) out.push(current)
  return out
}

export function parseToolPatternsInput(text, { fallback = [] } = {}) {
  const values = Array.isArray(text)
    ? text.map(String)
    : String(text ?? '').split(',')
  const out = [...new Set(values.map(s => s.trim()).filter(Boolean))]
  return out.length > 0 ? out : [...fallback]
}

export function mcpSecretRef(serverName, section, key) {
  return `\${mcp:servers.${serverName}.${section}.${key}}`
}

export function envRef(key) {
  return '${env:' + key + '}'
}

export function grantMcpWrite(config = {}, roles = []) {
  const next = structuredClone(config ?? {})
  next.agents = next.agents ?? {}
  next.agents.capabilities = next.agents.capabilities ?? {}
  for (const raw of roles ?? []) {
    const role = String(raw ?? '').trim()
    if (!role) continue
    const entry = next.agents.capabilities[role] ?? { grant: [], deny: [] }
    const grant = [...new Set([...(entry.grant ?? []), 'mcp_write'])]
    const deny = (entry.deny ?? []).filter(id => id !== 'mcp_write')
    next.agents.capabilities[role] = { ...entry, grant, deny }
  }
  return next
}

export function revokeMcpWrite(config = {}, roles = []) {
  const next = structuredClone(config ?? {})
  const caps = next.agents?.capabilities ?? {}
  const targets = roles.length > 0 ? roles : Object.keys(caps)
  for (const role of targets) {
    const entry = caps[role]
    if (!entry) continue
    entry.grant = (entry.grant ?? []).filter(id => id !== 'mcp_write')
    // `qa` trae mcp_write base: revocarla requiere deny explícito.
    entry.deny = [...new Set([...(entry.deny ?? []), 'mcp_write'])]
  }
  return next
}

function mcpWriteRoles(config = {}) {
  const caps = config?.agents?.capabilities ?? {}
  return Object.entries(caps)
    .filter(([, entry]) => (entry?.grant ?? []).includes('mcp_write'))
    .map(([role]) => role)
}

async function promptMcpWriteGrants({ config = {}, serverName }) {
  const existing = mcpWriteRoles(config)
  const choice = await promptList(`¿Permitir que agentes usen escritura MCP con "${serverName}"?`, [
    { name: 'No cambiar permisos de agentes (recomendado)', value: 'none' },
    { name: 'Solo programador', value: 'programador' },
    { name: 'Solo qa', value: 'qa' },
    { name: 'programador + qa', value: 'programador,qa' },
    { name: 'programador + qa + implementer', value: 'programador,qa,implementer' },
    { name: 'Otros roles (nombres separados por coma)', value: 'custom' },
    ...(existing.length > 0
      ? [{ name: `Quitar mcp_write a todos los roles (actual: ${existing.join(', ')})`, value: 'revoke' }]
      : []),
  ])
  if (choice === 'none') return { config, changed: false }
  if (choice === 'revoke') {
    const next = revokeMcpWrite(config)
    console.log(chalk.green('  ✓ mcp_write revocado de todos los roles\n'))
    return { config: next, changed: JSON.stringify(next) !== JSON.stringify(config) }
  }
  let roles = []
  if (choice === 'custom') {
    const raw = await promptInput('Roles (coma):', '', v => String(v ?? '').trim() ? true : 'Requerido')
    roles = String(raw).split(',').map(s => s.trim()).filter(Boolean)
  } else {
    roles = String(choice).split(',').map(s => s.trim()).filter(Boolean)
  }
  if (roles.length === 0) return { config, changed: false }
  const next = grantMcpWrite(config, roles)
  console.log(chalk.green(`  ✓ mcp_write otorgado a: ${roles.join(', ')}`))
  console.log(chalk.gray('    Los wrappers se actualizan al guardar (setup) o con: harness regenerate-agents\n'))
  return { config: next, changed: JSON.stringify(next) !== JSON.stringify(config) }
}

export function setMcpServerSecret(mcp = {}, serverName, section, key, value) {
  const next = structuredClone(mcp ?? {})
  next.servers = next.servers ?? {}
  next.servers[serverName] = next.servers[serverName] ?? {}
  next.servers[serverName][section] = next.servers[serverName][section] ?? {}
  next.servers[serverName][section][key] = value
  return next
}

export function deleteMcpServerSecret(mcp = {}, serverName, section, key) {
  const next = structuredClone(mcp ?? {})
  if (next?.servers?.[serverName]?.[section]) delete next.servers[serverName][section][key]
  return next
}

export function buildMcpServerRecord(input = {}) {
  const errors = []
  const name = String(input.name ?? '').trim()
  const nameError = validateMcpServerName(name)
  if (nameError) errors.push(`name: ${nameError}`)
  const transport = input.transport === 'http' ? 'http' : 'stdio'
  const server = {
    transport,
    allowed_tools: Array.isArray(input.allowed_tools) && input.allowed_tools.length > 0
      ? input.allowed_tools
      : ['*'],
    read_only_tools: Array.isArray(input.read_only_tools) ? input.read_only_tools : [],
    allow_write: input.allow_write === true,
  }
  if (Number(input.timeout_ms) > 0) server.timeout_ms = Number(input.timeout_ms)
  if (transport === 'stdio') {
    const command = String(input.command ?? '').trim()
    if (!command) errors.push('command es obligatorio para transport=stdio')
    server.command = command
    server.args = Array.isArray(input.args) ? input.args : parseArgsInput(input.args)
  } else {
    const url = String(input.url ?? '').trim()
    if (!/^https?:\/\//.test(url)) errors.push('url http(s) válida es obligatoria para transport=http')
    server.url = url
  }
  if (input.cwd !== undefined && String(input.cwd).trim()) server.cwd = String(input.cwd).trim()
  if (input.env && Object.keys(input.env).length > 0) server.env = { ...input.env }
  if (transport === 'http' && input.headers && Object.keys(input.headers).length > 0) {
    server.headers = { ...input.headers }
  }
  return { ok: errors.length === 0, errors, name, server }
}

export function deleteMcpServerEntries(config = {}, mcp = {}, name) {
  const nextConfig = structuredClone(config ?? {})
  const nextMcp = structuredClone(mcp ?? {})
  if (nextConfig?.mcp?.servers) delete nextConfig.mcp.servers[name]
  if (nextMcp?.servers) {
    delete nextMcp.servers[name]
    if (Object.keys(nextMcp.servers).length === 0) delete nextMcp.servers
  }
  return { config: nextConfig, mcp: nextMcp }
}

export function summarizeMcpServer(config = {}, name) {
  const server = config?.mcp?.servers?.[name]
  if (!server) return `${name} (no configurado)`
  const endpoint = server.transport === 'http'
    ? server.url
    : [server.command, ...(server.args ?? [])].join(' ')
  const write = server.allow_write === true ? 'write=on' : 'write=off'
  return `${name} [${server.transport ?? 'stdio'}] ${endpoint} · read-only=${(server.read_only_tools ?? []).join(',') || 'ninguna'} · ${write}`
}

async function promptInput(message, defaultValue = '', validate = null) {
  const { value } = await inquirer.prompt([{
    type: 'input', name: 'value', message, default: defaultValue,
    validate: validate ?? undefined,
  }])
  return String(value ?? '').trim()
}

async function promptPassword(message) {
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

async function reusableEnvVariables({ cwd, mcp = {}, envRefs = {}, envUpdates = {} }) {
  const out = []
  const seenRefs = new Set()
  const add = (keyLabel, ref, source) => {
    const value = String(ref ?? '')
    if (!value || seenRefs.has(value)) return
    seenRefs.add(value)
    out.push({ name: `${keyLabel} → ${value}${source ? ` [${source}]` : ''}`, value })
  }
  const projectEnv = await readProjectEnv(cwd).catch(() => ({}))
  for (const [key, ref] of Object.entries(envRefs ?? {})) {
    const value = String(ref ?? '')
    const source = value.startsWith('${env:')
      ? (envUpdates[key] !== undefined || projectEnv[key] !== undefined ? '.env' : 'entorno')
      : 'mcp.config.json'
    add(key, value, source)
  }
  for (const key of Object.keys(envUpdates ?? {})) add(key, envRef(key), '.env')
  for (const key of Object.keys(projectEnv)) add(key, envRef(key), '.env')
  for (const [server, cfg] of Object.entries(mcp?.servers ?? {})) {
    for (const key of Object.keys(cfg?.env ?? {})) {
      add(`${server}.${key}`, mcpSecretRef(server, 'env', key), 'mcp.config.json')
    }
  }
  return out
}

async function editEntries({
  refs = {},
  mcp = {},
  serverName,
  section,
  label,
  cwd = process.cwd(),
  envUpdates = {},
  serverEnvRefs = {},
}) {
  let currentRefs = { ...(refs ?? {}) }
  let currentMcp = mcp
  const isEnvSection = section === 'env'
  for (;;) {
    const keys = Object.keys(currentRefs)
    console.log(chalk.gray(`\n  ${label}:`))
    if (keys.length === 0) console.log(chalk.gray('    (vacío)'))
    for (const key of keys) console.log(chalk.gray(`    ${key} -> ${currentRefs[key]}`))
    const action = await promptList(`¿${label}?`, [
      ...keys.map(key => ({ name: `Editar ${key}`, value: `edit:${key}` })),
      { name: `Agregar ${label}`, value: 'add' },
      ...(keys.length > 0 ? [{ name: 'Eliminar', value: 'remove' }] : []),
      { name: 'Listo', value: 'done' },
    ])
    if (action === 'done') break
    if (action === 'add') {
      const key = await promptInput('Nombre (ej. API_TOKEN / Authorization):', '', value => {
        const v = String(value ?? '').trim()
        if (!v) return 'Requerido'
        if (!/^[A-Za-z0-9_-]+$/.test(v)) return 'Solo letras, números, _ y -'
        if (Object.prototype.hasOwnProperty.call(currentRefs, v)) return 'Ya existe'
        return true
      })
      if (isEnvSection) {
        const store = await promptList(`¿Dónde guardar ${key}?`, [
          { name: `Variable de entorno (.env del proyecto) → \${env:${key}}`, value: 'env' },
          { name: `Secreto en mcp.config.json → \${mcp:servers.${serverName}.env.${key}}`, value: 'mcp' },
        ])
        if (store === 'env') {
          const projectEnv = await readProjectEnv(cwd).catch(() => ({}))
          const fromProcess = process.env[key] !== undefined && process.env[key] !== ''
          const existing = fromProcess ? process.env[key] : projectEnv[key]
          let useExisting = false
          if (existing !== undefined && existing !== null && existing !== '') {
            useExisting = await promptConfirm(
              `La variable ${key} ya existe en ${fromProcess ? 'el entorno del proceso' : '.env'}. ¿Usarla sin pedir valor?`,
              true
            )
          }
          if (useExisting) {
            currentRefs[key] = envRef(key)
            console.log(chalk.green(`  ✓ env.${key} -> ${envRef(key)} (variable existente)\n`))
            continue
          }
          const value = await promptPassword(`Valor de ${key} (se escribe en .env como ${key}=...):`)
          if (!value) {
            console.log(chalk.yellow('  Valor vacío: no se agregó.\n'))
            continue
          }
          currentRefs[key] = envRef(key)
          envUpdates[key] = value
          console.log(chalk.green(`  ✓ env.${key} -> ${envRef(key)} (se escribe en .env al guardar)\n`))
          continue
        }
        const value = await promptPassword(`Valor de ${key} (se guarda en mcp.config.json):`)
        if (!value) {
          console.log(chalk.yellow('  Valor vacío: no se agregó.\n'))
          continue
        }
        currentRefs[key] = mcpSecretRef(serverName, section, key)
        currentMcp = setMcpServerSecret(currentMcp, serverName, section, key, value)
        console.log(chalk.green(`  ✓ ${section}.${key} agregado\n`))
        continue
      }
      if (section === 'headers') {
        const reusable = await reusableEnvVariables({
          cwd,
          mcp: currentMcp,
          envRefs: serverEnvRefs,
          envUpdates,
        })
        const mode = await promptList(`Valor de ${key}:`, [
          { name: 'Escribir o pegar el valor completo (se guarda en mcp.config.json)', value: 'manual' },
          ...(reusable.length > 0
            ? [{ name: 'Reusar una variable configurada (.env / mcp.config.json)', value: 'var' }]
            : []),
        ])
        if (mode === 'var') {
          const chosenRef = reusable.length === 1
            ? reusable[0].value
            : await promptList('Variable a usar:', reusable)
          const prefix = await promptInput(
            'Prefijo opcional (ej. Bearer; se antepone con un espacio; vacío = solo la variable):',
            ''
          )
          const expr = prefix ? `${prefix} ${chosenRef}` : chosenRef
          currentRefs[key] = expr
          currentMcp = deleteMcpServerSecret(currentMcp, serverName, section, key)
          console.log(chalk.green(`  ✓ headers.${key} -> ${expr}\n`))
          continue
        }
        const value = await promptPassword('Valor completo del header (ej. Bearer <token>; admite ${env:VAR}):')
        if (!value) {
          console.log(chalk.yellow('  Valor vacío: no se agregó.\n'))
          continue
        }
        currentRefs[key] = mcpSecretRef(serverName, section, key)
        currentMcp = setMcpServerSecret(currentMcp, serverName, section, key, value)
        console.log(chalk.green(`  ✓ ${section}.${key} agregado\n`))
        continue
      }
      const value = await promptPassword(`Valor de ${key} (se guarda en mcp.config.json):`)
      if (!value) {
        console.log(chalk.yellow('  Valor vacío: no se agregó.\n'))
        continue
      }
      currentRefs[key] = mcpSecretRef(serverName, section, key)
      currentMcp = setMcpServerSecret(currentMcp, serverName, section, key, value)
      console.log(chalk.green(`  ✓ ${section}.${key} agregado\n`))
      continue
    }
    if (action === 'remove') {
      const key = await promptList('¿Cuál eliminar?', keys)
      if (await promptConfirm(`¿Eliminar ${section}.${key}?`, false)) {
        delete currentRefs[key]
        currentMcp = deleteMcpServerSecret(currentMcp, serverName, section, key)
        console.log(chalk.green(`  ✓ ${section}.${key} eliminado\n`))
      }
      continue
    }
    if (String(action).startsWith('edit:')) {
      const key = String(action).slice(5)
      const currentRef = String(currentRefs[key] ?? '')
      if (isEnvSection) {
        const store = await promptList(`¿Dónde guardar ${key}?`, [
          { name: `Variable de entorno (.env del proyecto) → \${env:${key}}`, value: 'env' },
          { name: `Secreto en mcp.config.json → \${mcp:servers.${serverName}.env.${key}}`, value: 'mcp' },
        ])
        if (store === 'env') {
          const value = await promptPassword(`Nuevo valor para ${key} en .env (Enter = mantener):`)
          let nextValue = value
          if (!nextValue && !currentRef.startsWith('${env:')) {
            const currentSecret = currentMcp?.servers?.[serverName]?.env?.[key]
            if (typeof currentSecret === 'string' && currentSecret) nextValue = currentSecret
          }
          if (!nextValue) {
            console.log(chalk.gray('  Sin cambios.\n'))
            continue
          }
          envUpdates[key] = nextValue
          currentRefs[key] = envRef(key)
          currentMcp = deleteMcpServerSecret(currentMcp, serverName, 'env', key)
          console.log(chalk.green(`  ✓ env.${key} -> ${envRef(key)} (se escribe en .env al guardar)\n`))
          continue
        }
        const value = await promptPassword(`Nuevo valor para ${key} en mcp.config.json (Enter = mantener):`)
        let nextValue = value
        if (!nextValue && currentRef.startsWith('${env:')) {
          const projectEnv = await readProjectEnv(cwd).catch(() => ({}))
          const fromEnv = envUpdates[key] ?? projectEnv[key] ?? process.env[key]
          if (typeof fromEnv === 'string' && fromEnv) nextValue = fromEnv
        }
        if (!nextValue) {
          console.log(chalk.gray('  Sin cambios.\n'))
          continue
        }
        delete envUpdates[key]
        currentRefs[key] = mcpSecretRef(serverName, 'env', key)
        currentMcp = setMcpServerSecret(currentMcp, serverName, 'env', key, nextValue)
        console.log(chalk.green(`  ✓ env.${key} actualizado en mcp.config.json\n`))
        continue
      }
      if (section === 'headers') {
        const reusable = await reusableEnvVariables({
          cwd,
          mcp: currentMcp,
          envRefs: serverEnvRefs,
          envUpdates,
        })
        console.log(chalk.gray(`  Valor actual: ${currentRef}`))
        const mode = await promptList(`Nuevo valor para ${key}:`, [
          { name: 'Mantener actual', value: 'keep' },
          { name: 'Escribir o pegar nuevo valor (se guarda en mcp.config.json)', value: 'manual' },
          ...(reusable.length > 0
            ? [{ name: 'Reusar una variable configurada (.env / mcp.config.json)', value: 'var' }]
            : []),
        ])
        if (mode === 'keep') {
          console.log(chalk.gray('  Sin cambios.\n'))
          continue
        }
        if (mode === 'var') {
          const chosenRef = reusable.length === 1
            ? reusable[0].value
            : await promptList('Variable a usar:', reusable)
          const prefix = await promptInput(
            'Prefijo opcional (ej. Bearer; se antepone con un espacio; vacío = solo la variable):',
            ''
          )
          const expr = prefix ? `${prefix} ${chosenRef}` : chosenRef
          currentRefs[key] = expr
          currentMcp = deleteMcpServerSecret(currentMcp, serverName, 'headers', key)
          console.log(chalk.green(`  ✓ headers.${key} -> ${expr}\n`))
          continue
        }
        const value = await promptPassword(`Nuevo valor para ${key} (Enter = mantener):`)
        if (!value) {
          console.log(chalk.gray('  Sin cambios.\n'))
          continue
        }
        currentRefs[key] = mcpSecretRef(serverName, 'headers', key)
        currentMcp = setMcpServerSecret(currentMcp, serverName, 'headers', key, value)
        console.log(chalk.green(`  ✓ headers.${key} actualizado\n`))
        continue
      }
      const value = await promptPassword(`Nuevo valor para ${key} (Enter = mantener):`)
      if (!value) {
        console.log(chalk.gray('  Sin cambios.\n'))
        continue
      }
      currentRefs[key] = mcpSecretRef(serverName, section, key)
      currentMcp = setMcpServerSecret(currentMcp, serverName, section, key, value)
      console.log(chalk.green(`  ✓ ${section}.${key} actualizado\n`))
    }
  }
  return { refs: currentRefs, mcp: currentMcp, envUpdates }
}

export const DEFAULT_READ_ONLY_TOOLS = Object.freeze([
  'get_*',
  'list_*',
  'find_*',
  'query_*',
  'search_*',
  'read_*',
  'describe_*',
  'count_*',
  'fetch_*',
])

export function defaultTokenEnvName(serverName) {
  const base = String(serverName ?? 'MCP')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase() || 'MCP'
  return base.endsWith('_TOKEN') ? base : `${base}_TOKEN`
}

function normalizeBearerToken(value) {
  return String(value ?? '').trim().replace(/^Bearer\s+/i, '').trim()
}

async function promptBearerAuth({ serverName, cwd, mcp, envUpdates }) {
  const defaultVar = defaultTokenEnvName(serverName)
  const envKeyRaw = await promptInput(
    `Nombre de variable de entorno para el token (Enter = ${defaultVar}):`,
    defaultVar,
    v => /^[A-Za-z_][A-Za-z0-9_]*$/.test(String(v ?? '').trim()) || 'Solo letras, números y _'
  )
  const envKey = String(envKeyRaw ?? '').trim() || defaultVar
  const store = await promptList(`¿Dónde guardar el token ${envKey}?`, [
    { name: `Variable en .env del proyecto → Bearer \${env:${envKey}} (recomendado)`, value: 'env' },
    { name: `Secreto en mcp.config.json → Bearer \${mcp:servers.${serverName}.headers.Authorization}`, value: 'mcp' },
  ])
  if (store === 'env') {
    const projectEnv = await readProjectEnv(cwd).catch(() => ({}))
    const fromProcess = process.env[envKey] !== undefined && process.env[envKey] !== ''
    const existing = fromProcess ? process.env[envKey] : projectEnv[envKey]
    let useExisting = false
    if (existing !== undefined && existing !== null && existing !== '') {
      useExisting = await promptConfirm(
        `La variable ${envKey} ya existe en ${fromProcess ? 'el entorno' : '.env'}. ¿Usarla sin pedir valor?`,
        true
      )
    }
    if (!useExisting) {
      let token = ''
      while (!token) {
        token = normalizeBearerToken(await promptPassword(`Token de ${serverName} (sin "Bearer"; se guarda en .env como ${envKey}=...):`))
        if (!token) console.log(chalk.yellow('  Token requerido.\n'))
      }
      envUpdates[envKey] = token
    }
    return {
      headers: { Authorization: `Bearer ${envRef(envKey)}` },
      mcp,
    }
  }
  let token = ''
  while (!token) {
    token = normalizeBearerToken(await promptPassword(`Token de ${serverName} (sin "Bearer"; se guarda en mcp.config.json):`))
    if (!token) console.log(chalk.yellow('  Token requerido.\n'))
  }
  return {
    headers: { Authorization: `Bearer ${mcpSecretRef(serverName, 'headers', 'Authorization')}` },
    mcp: setMcpServerSecret(mcp, serverName, 'headers', 'Authorization', token),
  }
}

// Alta rápida: URL/comando + auth + permisos. Lo avanzado (timeout, tools,
// cwd) queda detrás de una única pregunta opcional.
async function promptNewServer({ name, mcp, cwd, envUpdates }) {
  let nextMcp = mcp
  const transport = await promptList(`Transporte de "${name}":`, [
    { name: 'http (URL de servidor MCP local/remoto)', value: 'http' },
    { name: 'stdio (comando local)', value: 'stdio' },
  ])
  let command = ''
  let args = []
  let serverCwd = ''
  let url = ''
  let envRefs = {}
  let headers = {}
  if (transport === 'stdio') {
    command = await promptInput('Comando:', '', v => String(v ?? '').trim() ? true : 'Requerido')
    const argsRaw = await promptInput('Argumentos (Enter = ninguno; espacios/comillas o JSON array):', '')
    args = parseArgsInput(argsRaw)
    const wantsEnv = await promptConfirm('¿El proceso necesita variables de entorno/tokens?', false)
    if (wantsEnv) {
      const res = await editEntries({
        refs: envRefs,
        mcp: nextMcp,
        serverName: name,
        section: 'env',
        label: 'variables de entorno',
        cwd,
        envUpdates,
      })
      envRefs = res.refs
      nextMcp = res.mcp
    }
  } else {
    url = await promptInput('URL del servidor MCP:', '', v => /^https?:\/\//.test(String(v ?? '').trim()) || 'URL http(s) válida')
    const wantsEnv = await promptConfirm('¿Agregar variables de entorno al servidor?', false)
    if (wantsEnv) {
      const res = await editEntries({
        refs: envRefs,
        mcp: nextMcp,
        serverName: name,
        section: 'env',
        label: 'variables de entorno',
        cwd,
        envUpdates,
      })
      envRefs = res.refs
      nextMcp = res.mcp
    }
    const auth = await promptList(`¿Cómo se autentica "${name}"?`, [
      { name: 'Bearer token en Authorization (recomendado)', value: 'bearer' },
      { name: 'Header personalizado (editor de headers)', value: 'custom' },
      { name: 'Sin autenticación', value: 'none' },
    ])
    if (auth === 'bearer') {
      const res = await promptBearerAuth({ serverName: name, cwd, mcp: nextMcp, envUpdates })
      headers = res.headers
      nextMcp = res.mcp
    } else if (auth === 'custom') {
      const res = await editEntries({
        refs: headers,
        mcp: nextMcp,
        serverName: name,
        section: 'headers',
        label: 'headers',
        cwd,
        envUpdates,
        serverEnvRefs: envRefs,
      })
      headers = res.refs
      nextMcp = res.mcp
    }
  }

  const accessMode = await promptList(`Permisos de "${name}":`, [
    { name: 'Lectura y escritura (recomendado)', value: 'rw' },
    { name: 'Solo lectura (bloquea escritura)', value: 'ro' },
  ])
  const allowWrite = accessMode === 'rw'
  let allowedTools = ['*']
  let readOnlyTools = allowWrite ? [...DEFAULT_READ_ONLY_TOOLS] : ['*']
  let timeoutMs = 30000
  const advanced = await promptConfirm(
    '¿Configuración avanzada (timeout, tools permitidas/read-only, cwd)?',
    false
  )
  if (advanced) {
    const timeoutRaw = await promptInput('Timeout ms:', String(timeoutMs), value => {
      const n = Number(value)
      return Number.isInteger(n) && n > 0 || 'Entero positivo'
    })
    timeoutMs = Number(timeoutRaw)
    if (transport === 'stdio') {
      serverCwd = await promptInput('Directorio de trabajo (opcional):', '')
    }
    const allowedRaw = await promptInput('Tools permitidas (glob, coma; * = todas):', allowedTools.join(','))
    allowedTools = parseToolPatternsInput(allowedRaw, { fallback: ['*'] })
    const readOnlyRaw = await promptInput('Tools read-only (glob, coma):', readOnlyTools.join(','))
    readOnlyTools = parseToolPatternsInput(readOnlyRaw, { fallback: [] })
  }

  const record = buildMcpServerRecord({
    name,
    transport,
    command,
    args,
    cwd: serverCwd,
    url,
    timeout_ms: timeoutMs,
    allowed_tools: allowedTools,
    read_only_tools: readOnlyTools,
    allow_write: allowWrite,
    env: envRefs,
    headers: transport === 'http' ? headers : undefined,
  })
  if (!record.ok) throw new Error(record.errors.join('; '))
  return { server: record.server, mcp: nextMcp }
}

// Edición rápida por menú: solo se pide lo que el usuario elige cambiar.
async function promptEditServer({ name, existing, mcp, cwd, envUpdates, config = {} }) {
  const draft = structuredClone(existing ?? {})
  let nextConfig = config
  draft.transport = draft.transport === 'http' ? 'http' : 'stdio'
  draft.allowed_tools = Array.isArray(draft.allowed_tools) && draft.allowed_tools.length > 0 ? draft.allowed_tools : ['*']
  draft.read_only_tools = Array.isArray(draft.read_only_tools) ? draft.read_only_tools : []
  draft.timeout_ms = Number(draft.timeout_ms) > 0 ? Number(draft.timeout_ms) : 30000
  draft.allow_write = draft.allow_write === true
  draft.env = { ...(draft.env ?? {}) }
  draft.headers = { ...(draft.headers ?? {}) }
  draft.args = Array.isArray(draft.args) ? draft.args : []
  let nextMcp = mcp

  for (;;) {
    console.log(chalk.cyan(`\n── Editar MCP "${name}" ─────────────────────────────\n`))
    console.log(chalk.gray(`  ${summarizeMcpServer({ mcp: { servers: { [name]: draft } } }, name)}`))
    if (draft.read_only_tools.length === 0) {
      console.log(chalk.yellow('  ⚠ read_only_tools vacío: ninguna tool se clasifica como lectura.'))
    }
    console.log()
    const action = await promptList(`¿Qué editar de "${name}"?`, [
      { name: draft.transport === 'http' ? 'URL del servidor' : 'Comando y argumentos', value: 'conn' },
      ...(draft.transport === 'http'
        ? [{ name: 'Autenticación / headers', value: 'headers' }]
        : []),
      { name: 'Variables de entorno', value: 'env' },
      { name: 'Permisos y tools (allow_write, read-only, allowed, timeout)', value: 'advanced' },
      ...(draft.allow_write === true
        ? [{ name: 'Permisos de agentes (mcp_write)', value: 'agents' }]
        : []),
      { name: 'Listo', value: 'done' },
    ])
    if (action === 'done') break
    if (action === 'conn') {
      if (draft.transport === 'http') {
        draft.url = await promptInput('URL del servidor MCP:', draft.url ?? '', v => /^https?:\/\//.test(String(v ?? '').trim()) || 'URL http(s) válida')
      } else {
        draft.command = await promptInput('Comando:', draft.command ?? '', v => String(v ?? '').trim() ? true : 'Requerido')
        const argsRaw = await promptInput('Argumentos (Enter = ninguno; espacios/comillas o JSON array):', draft.args.join(' '))
        draft.args = parseArgsInput(argsRaw)
      }
      continue
    }
    if (action === 'headers') {
      const res = await editEntries({
        refs: draft.headers,
        mcp: nextMcp,
        serverName: name,
        section: 'headers',
        label: 'headers',
        cwd,
        envUpdates,
        serverEnvRefs: draft.env,
      })
      draft.headers = res.refs
      nextMcp = res.mcp
      continue
    }
    if (action === 'env') {
      const res = await editEntries({
        refs: draft.env,
        mcp: nextMcp,
        serverName: name,
        section: 'env',
        label: 'variables de entorno',
        cwd,
        envUpdates,
      })
      draft.env = res.refs
      nextMcp = res.mcp
      continue
    }
    if (action === 'advanced') {
      const timeoutRaw = await promptInput('Timeout ms:', String(draft.timeout_ms), value => {
        const n = Number(value)
        return Number.isInteger(n) && n > 0 || 'Entero positivo'
      })
      draft.timeout_ms = Number(timeoutRaw)
      if (draft.transport === 'stdio') {
        draft.cwd = await promptInput('Directorio de trabajo (opcional):', draft.cwd ?? '')
      }
      const allowedRaw = await promptInput('Tools permitidas (glob, coma; * = todas):', draft.allowed_tools.join(','))
      draft.allowed_tools = parseToolPatternsInput(allowedRaw, { fallback: ['*'] })
      const roDefault = draft.read_only_tools.length > 0
        ? draft.read_only_tools.join(',')
        : DEFAULT_READ_ONLY_TOOLS.join(',')
      const roRaw = await promptInput('Tools read-only (glob, coma; vacío = ninguna):', roDefault)
      draft.read_only_tools = parseToolPatternsInput(roRaw, { fallback: [] })
      draft.allow_write = await promptConfirm('¿Permitir escritura (allow_write)?', draft.allow_write === true)
      continue
    }
    if (action === 'agents') {
      const grants = await promptMcpWriteGrants({ config: nextConfig, serverName: name })
      nextConfig = grants.config
      continue
    }
  }

  const record = buildMcpServerRecord({
    name,
    transport: draft.transport,
    command: draft.command,
    args: draft.args,
    cwd: draft.cwd,
    url: draft.url,
    timeout_ms: draft.timeout_ms,
    allowed_tools: draft.allowed_tools,
    read_only_tools: draft.read_only_tools,
    allow_write: draft.allow_write,
    env: draft.env,
    headers: draft.transport === 'http' ? draft.headers : undefined,
  })
  if (!record.ok) throw new Error(record.errors.join('; '))
  return { server: record.server, mcp: nextMcp, config: nextConfig }
}

export async function wizardMcpServers(config = {}, mcp = {}, { askFirst = false, cwd = process.cwd() } = {}) {
  let nextConfig = structuredClone(config ?? {})
  if (!nextConfig.mcp || typeof nextConfig.mcp !== 'object') nextConfig.mcp = { servers: {} }
  if (!nextConfig.mcp.servers || typeof nextConfig.mcp.servers !== 'object') nextConfig.mcp.servers = {}
  let nextMcp = structuredClone(mcp ?? {})
  const envUpdates = {}
  const beforeConfig = JSON.stringify(nextConfig)
  const beforeMcp = JSON.stringify(nextMcp)

  if (askFirst) {
    const names = Object.keys(nextConfig.mcp.servers)
    const edit = await promptConfirm(
      `¿Configurar/editar servidores MCP?${names.length ? ` (actuales: ${names.join(', ')})` : ' (ninguno configurado)'}`,
      false
    )
    if (!edit) return { config: nextConfig, mcp: nextMcp, changed: false, envUpdates }
  }

  for (;;) {
    const names = Object.keys(nextConfig.mcp.servers)
    console.log(chalk.cyan('\n── Servidores MCP ──────────────────────────────────\n'))
    if (names.length === 0) console.log(chalk.gray('  (ninguno configurado)'))
    for (const name of names) console.log(chalk.gray(`  ${summarizeMcpServer(nextConfig, name)}`))
    const action = await promptList('Servidores MCP:', [
      { name: 'Agregar servidor', value: 'add' },
      ...(names.length > 0 ? [{ name: 'Editar servidor', value: 'edit' }] : []),
      ...(names.length > 0 ? [{ name: 'Eliminar servidor', value: 'remove' }] : []),
      { name: 'Listo', value: 'done' },
    ])
    if (action === 'done') break
    if (action === 'add') {
      const name = await promptInput('Nombre del servidor MCP:', '', value => {
        const v = String(value ?? '').trim()
        if (!v) return 'Requerido'
        if (!NAME_RE.test(v)) return 'Solo letras, números, _ y -'
        if (Object.prototype.hasOwnProperty.call(nextConfig.mcp.servers, v)) return 'Ya existe'
        return true
      })
      const res = await promptNewServer({ name, mcp: nextMcp, cwd, envUpdates })
      nextConfig.mcp.servers[name] = res.server
      nextMcp = res.mcp
      if (res.server.allow_write === true) {
        const grants = await promptMcpWriteGrants({ config: nextConfig, serverName: name })
        nextConfig = grants.config
      }
      console.log(chalk.green(`\n  ✓ MCP "${name}" agregado a la configuración\n`))
      continue
    }
    if (action === 'edit') {
      const name = await promptList('Servidor a editar:', names)
      const existing = nextConfig.mcp.servers[name] ?? {}
      const res = await promptEditServer({ name, existing, mcp: nextMcp, cwd, envUpdates, config: nextConfig })
      nextConfig = res.config ?? nextConfig
      nextConfig.mcp.servers[name] = res.server
      nextMcp = res.mcp
      console.log(chalk.green(`\n  ✓ MCP "${name}" actualizado\n`))
      continue
    }
    if (action === 'remove') {
      const name = await promptList('Servidor a eliminar:', names)
      if (!await promptConfirm(`¿Eliminar servidor MCP "${name}" y sus secretos?`, false)) continue
      const res = deleteMcpServerEntries(nextConfig, nextMcp, name)
      nextConfig = res.config
      nextMcp = res.mcp
      if (!nextConfig.mcp?.servers) nextConfig.mcp = { ...(nextConfig.mcp ?? {}), servers: {} }
      console.log(chalk.green(`\n  ✓ MCP "${name}" eliminado\n`))
    }
  }
  const changed = JSON.stringify(nextConfig) !== beforeConfig ||
    JSON.stringify(nextMcp) !== beforeMcp ||
    Object.keys(envUpdates).length > 0
  return { config: nextConfig, mcp: nextMcp, changed, envUpdates }
}
