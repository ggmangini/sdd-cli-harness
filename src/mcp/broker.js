import fsExtra from 'fs-extra'
import { createHash } from 'crypto'
import { join } from 'path'
import { stableStringify } from '../config/normalize.js'
import { configuredServers, loadMcpRuntime, resolveServerConfig } from './config.js'
import { loadProjectEnv } from '../config/envFile.js'
import { createMcpClient } from './client.js'

const { appendFile, ensureDir } = fsExtra

function sha256(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex')
}

export function mcpTelemetryPath(cwd = process.cwd()) {
  return join(cwd, '.harness', 'telemetry', 'mcp.jsonl')
}

async function writeMcpTelemetry(cwd, entry) {
  try {
    await ensureDir(join(cwd, '.harness', 'telemetry'))
    await appendFile(mcpTelemetryPath(cwd), JSON.stringify(entry) + '\n', 'utf8')
  } catch { /* telemetría best-effort: nunca rompe la tool */ }
}

// ─── Broker MCP determinista ─────────────────────────────────────────────────
// El CLI es el único punto de invocación. Reglas:
// - `mode: 'read'` (default) solo permite tools que matcheen `read_only_tools`.
// - `mode: 'write'` además exige `allow_write: true` en el server config.
// - Toda tool debe matchear `allowed_tools` (default '*').
// - No se loguean secretos ni valores resueltos de env/headers.

export function globToRegExp(pattern) {
  const escaped = String(pattern ?? '')
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.')
  return new RegExp(`^${escaped}$`, 'i')
}

export function toolMatches(patterns, name) {
  const list = Array.isArray(patterns) ? patterns : []
  return list.some(pattern => globToRegExp(pattern).test(String(name ?? '')))
}

export function toolAccess(server, toolName) {
  if (!toolMatches(server?.allowed_tools ?? ['*'], toolName)) return null
  if (toolMatches(server?.read_only_tools ?? [], toolName)) return 'read'
  return 'write'
}

export async function listMcpServers({ cwd = process.cwd(), harness = null, mcpConfig = null } = {}) {
  const { harness: h } = await loadMcpRuntime(cwd, { harness, mcpConfig })
  return Object.entries(configuredServers(h)).map(([name, cfg]) => ({
    name,
    transport: cfg.transport ?? 'stdio',
    allow_write: cfg.allow_write === true,
    read_only_tools: cfg.read_only_tools ?? [],
    allowed_tools: cfg.allowed_tools ?? ['*'],
  }))
}

// `doctor --deep`: resuelve refs/transporte de cada servidor y hace
// initialize + tools/list. Nunca devuelve ni loguea valores de secretos.
export async function checkMcpServers({ cwd = process.cwd(), harness = null, mcpConfig = null, env = process.env } = {}) {
  const { harness: h, mcp } = await loadMcpRuntime(cwd, { harness, mcpConfig })
  const fullEnv = await loadProjectEnv(cwd, env)
  const out = []
  for (const name of Object.keys(configuredServers(h))) {
    try {
      const server = resolveServerConfig(h, mcp, name, { env: fullEnv })
      const client = createMcpClient(server, { env: fullEnv })
      try {
        const tools = await client.listTools()
        out.push({
          name,
          ok: true,
          transport: server.transport ?? 'stdio',
          tool_count: tools.length,
          read_count: tools.filter(t => toolAccess(server, t.name) === 'read').length,
          write_count: tools.filter(t => toolAccess(server, t.name) === 'write').length,
        })
      } finally {
        client.close()
      }
    } catch (err) {
      out.push({ name, ok: false, error: String(err?.message ?? err) })
    }
  }
  return out
}

// Catálogo MCP para el preflight: solo metadata (name/description/inputSchema/
// access). Nunca invoca tools de negocio ni guarda resultados/datos. Best-effort
// por server: un server caído se reporta como unavailable, no rompe el preflight.
export async function listMcpCatalog({
  cwd = process.cwd(),
  harness = null,
  mcpConfig = null,
  env = process.env,
  timeoutMs = null,
  maxTools = 100,
  maxDescriptionChars = 300,
  maxSchemaChars = 1500,
} = {}) {
  const { harness: h, mcp } = await loadMcpRuntime(cwd, { harness, mcpConfig })
  const fullEnv = await loadProjectEnv(cwd, env)
  const out = []
  for (const name of Object.keys(configuredServers(h))) {
    try {
      const server = resolveServerConfig(h, mcp, name, { env: fullEnv })
      if (Number(timeoutMs) > 0) server.timeout_ms = Number(timeoutMs)
      const client = createMcpClient(server, { env: fullEnv })
      try {
        const tools = await client.listTools()
        const limit = Number(maxTools) > 0 ? Number(maxTools) : 100
        const list = tools.slice(0, limit).map(tool => {
          const rawSchema = tool.inputSchema ?? null
          let inputSchema = rawSchema
          if (rawSchema !== null) {
            try {
              const serialized = JSON.stringify(rawSchema)
              if (serialized.length > maxSchemaChars) {
                inputSchema = { truncated: true, preview: serialized.slice(0, maxSchemaChars) }
              }
            } catch {
              inputSchema = null
            }
          }
          return {
            name: String(tool.name ?? ''),
            description: String(tool.description ?? '').slice(0, maxDescriptionChars),
            access: toolAccess(server, tool.name) ?? 'blocked',
            inputSchema,
          }
        })
        out.push({
          server: name,
          transport: server.transport ?? 'stdio',
          ok: true,
          tool_count: tools.length,
          truncated: tools.length > list.length,
          tools: list,
        })
      } finally {
        client.close()
      }
    } catch (err) {
      const raw = String(err?.message ?? err)
      out.push({
        server: name,
        transport: configuredServers(h)[name]?.transport ?? 'stdio',
        ok: false,
        error: raw.slice(0, 300),
        tool_count: 0,
        tools: [],
      })
    }
  }
  return out
}

export async function listMcpTools({ cwd = process.cwd(), serverName = null, harness = null, mcpConfig = null, env = process.env } = {}) {
  const { harness: h, mcp } = await loadMcpRuntime(cwd, { harness, mcpConfig })
  const fullEnv = await loadProjectEnv(cwd, env)
  const names = serverName ? [serverName] : Object.keys(configuredServers(h))
  const out = []
  for (const name of names) {
    const server = resolveServerConfig(h, mcp, name, { env: fullEnv })
    const client = createMcpClient(server, { env: fullEnv })
    try {
      const tools = await client.listTools()
      out.push({
        server: name,
        transport: server.transport ?? 'stdio',
        tools: tools.map(tool => ({
          name: tool.name,
          description: tool.description ?? '',
          access: toolAccess(server, tool.name) ?? 'blocked',
          inputSchema: tool.inputSchema ?? null,
        })),
      })
    } finally {
      client.close()
    }
  }
  return serverName ? out[0] : out
}

export async function callMcpTool({
  cwd = process.cwd(),
  serverName,
  toolName,
  args = {},
  mode = 'read',
  harness = null,
  mcpConfig = null,
  env = process.env,
  telemetry = true,
  timeoutMs = null,
} = {}) {
  if (!serverName) throw new Error('MCP: falta nombre de servidor')
  if (!toolName) throw new Error('MCP: falta nombre de tool')
  const { harness: h, mcp } = await loadMcpRuntime(cwd, { harness, mcpConfig })
  const fullEnv = await loadProjectEnv(cwd, env)
  const server = resolveServerConfig(h, mcp, serverName, { env: fullEnv })
  const access = toolAccess(server, toolName)
  if (!access) {
    throw new Error(`MCP "${serverName}": tool "${toolName}" no está en allowed_tools; invocación bloqueada`)
  }
  if (mode !== 'write' && access !== 'read') {
    throw new Error(
      `MCP "${serverName}": tool "${toolName}" no es read-only; ` +
      'declarala en read_only_tools o usá harness mcp exec (requiere allow_write)'
    )
  }
  if (mode === 'write') {
    if (server.allow_write !== true) {
      throw new Error(`MCP "${serverName}": allow_write=false; escritura bloqueada por configuración`)
    }
    if (access !== 'write') {
      throw new Error(`MCP "${serverName}": "${toolName}" está clasificada read-only, no como escritura`)
    }
  }
  if (Number(timeoutMs) > 0) server.timeout_ms = Number(timeoutMs)
  const client = createMcpClient(server, { env: fullEnv })
  const argsHash = sha256(stableStringify(args ?? {}))
  const started = Date.now()
  const recordTelemetry = (result, isError) => {
    if (telemetry === false) return
    const data = result?.structuredContent ?? result?.content ?? result ?? null
    return writeMcpTelemetry(cwd, {
      at: new Date().toISOString(),
      server: serverName,
      tool: toolName,
      access,
      mode,
      args_hash: argsHash,
      result_hash: sha256(stableStringify(data)),
      is_error: isError === true,
      duration_ms: Date.now() - started,
    })
  }
  try {
    const result = await client.callTool(toolName, args)
    await recordTelemetry(result, result?.isError === true)
    return {
      server: serverName,
      tool: toolName,
      access,
      isError: result?.isError === true,
      duration_ms: Date.now() - started,
      result,
    }
  } catch (err) {
    await recordTelemetry({ error: String(err?.message ?? err) }, true)
    throw err
  } finally {
    client.close()
  }
}

export function toolResultText(result) {
  const content = result?.result?.content
  if (Array.isArray(content)) {
    return content
      .map(item => item?.type === 'text' ? String(item.text ?? '') : JSON.stringify(item))
      .join('\n')
  }
  if (result?.result?.structuredContent !== undefined) {
    return JSON.stringify(result.result.structuredContent, null, 2)
  }
  return JSON.stringify(result?.result ?? null, null, 2)
}
