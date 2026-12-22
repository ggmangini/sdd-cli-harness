import { loadHarnessConfig, loadMcpConfig } from '../config/loader.js'

// ─── Configuración MCP genérica del proyecto ─────────────────────────────────
// `harness.config.json → mcp.servers` declara servidores (transporte,
// comando/url, allowlists). Los secretos viven solo en `mcp.config.json` y se
// referencian con `${mcp:ruta.clave}`; también `${env:VAR}`. Nunca se loguea el
// valor resuelto.

const REF_RE = /\$\{(env|mcp):([^}]+)\}/g

function getPath(obj, path) {
  const parts = String(path ?? '').split('.').map(s => s.trim()).filter(Boolean)
  let cur = obj
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined
    cur = cur[part]
  }
  return cur
}

export function resolveMcpRefs(value, { env = process.env, mcp = {} } = {}, depth = 0) {
  if (depth > 5) throw new Error('MCP: referencia recursiva demasiado profunda (${env:..}/${mcp:..})')
  if (typeof value === 'string') {
    let changed = false
    const replaced = value.replace(REF_RE, (_all, kind, key) => {
      changed = true
      if (kind === 'env') {
        const val = env?.[key]
        if (val === undefined || val === null || val === '') {
          throw new Error(`MCP: variable de entorno requerida ausente: ${key}`)
        }
        return String(val)
      }
      const val = getPath(mcp, key)
      if (val === undefined || val === null || val === '') {
        throw new Error(`MCP: secreto requerido ausente en mcp.config.json: ${key}`)
      }
      return String(val)
    })
    // Un valor de mcp.config.json puede a su vez contener ${env:..} (p. ej.
    // "Bearer ${env:TWENTY_API_TOKEN}"). Se expande hasta estabilizar.
    if (changed && /\$\{(env|mcp):[^}]+\}/.test(replaced)) {
      return resolveMcpRefs(replaced, { env, mcp }, depth + 1)
    }
    return replaced
  }
  if (Array.isArray(value)) return value.map(item => resolveMcpRefs(item, { env, mcp }, depth))
  if (value && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) out[k] = resolveMcpRefs(v, { env, mcp }, depth)
    return out
  }
  return value
}

export function configuredServers(harness = {}) {
  return harness?.mcp?.servers ?? {}
}

export function hasMcpServer(harness, name) {
  return Object.prototype.hasOwnProperty.call(configuredServers(harness), String(name ?? ''))
}

export async function loadMcpRuntime(cwd = process.cwd(), { harness = null, mcpConfig = null } = {}) {
  const resolvedHarness = harness ?? await loadHarnessConfig(cwd).catch(() => ({}))
  let resolvedMcp = mcpConfig
  if (resolvedMcp === null) {
    resolvedMcp = await loadMcpConfig(cwd).catch(() => ({}))
  }
  return { harness: resolvedHarness, mcp: resolvedMcp ?? {} }
}

export function resolveServerConfig(harness, mcp, name, { env = process.env } = {}) {
  const raw = configuredServers(harness)[name]
  if (!raw) {
    throw new Error(`Servidor MCP no configurado: "${name}" (declaralo en harness.config.json → mcp.servers)`)
  }
  const resolved = resolveMcpRefs(raw, { mcp, env })
  if ((resolved.transport ?? 'stdio') === 'stdio' && !String(resolved.command ?? '').trim()) {
    throw new Error(`MCP "${name}": transport stdio requiere "command"`)
  }
  if (resolved.transport === 'http' && !String(resolved.url ?? '').trim()) {
    throw new Error(`MCP "${name}": transport http requiere "url"`)
  }
  return resolved
}
