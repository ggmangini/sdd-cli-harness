import { analyzeToken, TOKEN_STATUS } from '../auth/tokenDiagnostics.js'
import { runShellCommand } from './shell.js'
import { validateHealthcheckSpec } from './probeSpec.js'
import { callMcpTool, toolResultText } from '../mcp/broker.js'

export function redactSecrets(text, secrets = []) {
  let out = String(text ?? '')
  for (const secret of secrets) {
    const value = String(secret ?? '')
    if (value.length >= 4) out = out.split(value).join('[REDACTED]')
  }
  return out
}

function tail(text, max = 500) {
  return String(text ?? '').slice(-max)
}

// Preflight read-only de entorno declarado en discovery.environment.
// No imprime ni guarda valores de secretos; reporta presencia/estado.
export async function runEnvironmentPreflight({
  discovery = null,
  cwd = process.cwd(),
  env = process.env,
  timeoutMs = 10000,
  shell = 'auto',
  introspection = null,
  catalog = false,
  catalogTimeoutMs = null,
  maxTools = 100,
  maxSchemaChars = 1500,
} = {}) {
  const environment = discovery?.environment
  const envApplicable = Boolean(environment && typeof environment === 'object' && environment.not_applicable !== true)
  const legacyIntrospection = Boolean(
    introspection && typeof introspection === 'object' && introspection.enabled !== false &&
    (introspection.mcp || String(introspection.command ?? '').trim())
  )
  if (!envApplicable && !legacyIntrospection && !catalog) {
    return { ok: true, skipped: true, results: [], missing: [], mcp_catalog: [] }
  }
  const envObj = envApplicable ? environment : {}
  const results = []
  const secrets = []
  const missing = []
  const unverified = []

  const runProbe = (command, timeout = timeoutMs) => runShellCommand(command, cwd, timeout, env, shell)

  for (const [index, credential] of (envObj.credentials ?? []).entries()) {
    const name = String(credential?.name ?? '').trim() || `credential[${index}]`
    const required = credential?.required !== false
    const howProvided = String(credential?.how_provided ?? '').trim()
    const value = String(env?.[name] ?? '')
    if (value) secrets.push(value)
    const analysis = analyzeToken(value)
    let status = analysis.status === TOKEN_STATUS.MISSING
      ? 'unverified'
      : (analysis.status === TOKEN_STATUS.EXPIRED ? 'expired' : analysis.status)
    let ok = true
    if (value) {
      ok = required ? (status !== 'missing' && status !== 'expired') : true
    }
    const item = {
      kind: 'credential',
      name,
      required,
      ...(howProvided ? { how_provided: howProvided } : {}),
      status,
      ok,
    }
    if (credential?.probe) {
      const probeCommand = String(credential.probe)
      const res = await runProbe(probeCommand)
      item.probe_command = probeCommand
      item.probe_code = res.code
      item.probe_output = redactSecrets(tail(res.output), secrets)
      if (res.code !== 0) {
        item.status = 'probe_failed'
        item.ok = !required
      } else {
        item.status = value ? status : 'verified'
        item.ok = true
      }
    } else if (!value) {
      // `required` expresa necesidad del ticket, no que el valor deba estar
      // exportado en el entorno del CLI. Sin probe ni valor observable en la
      // fuente declarada, el estado es no verificado y no bloquea start.
      item.status = 'unverified'
      item.ok = true
    }
    results.push(item)
    if (!item.ok) missing.push(name)
    else if (item.status === 'unverified') unverified.push(name)
  }

  for (const [index, service] of (envObj.services ?? []).entries()) {
    const name = String(service?.name ?? '').trim() || `service[${index}]`
    const required = service?.required !== false
    const item = { kind: 'service', name, required, status: 'declared', ok: true }
    if (service?.healthcheck !== undefined && service?.healthcheck !== null && service?.healthcheck !== '') {
      const spec = service.healthcheck
      const check = validateHealthcheckSpec(spec)
      if (!check.ok) {
        item.healthcheck = typeof spec === 'string' ? String(spec) : JSON.stringify(spec)
        item.error = check.errors.join('; ')
        item.status = 'declared_invalid'
        item.ok = !required
        results.push(item)
        if (!item.ok) missing.push(name)
        continue
      }
      if (check.kind === 'mcp') {
        item.healthcheck = `mcp:${spec.server}/${spec.tool}`
        try {
          const res = await callMcpTool({
            cwd,
            serverName: String(spec.server),
            toolName: String(spec.tool),
            args: spec.args ?? {},
            mode: 'read',
          })
          item.status = res.isError ? 'failed' : 'healthy'
          item.ok = !res.isError || !required
          item.output = redactSecrets(tail(toolResultText(res)), secrets)
        } catch (err) {
          item.status = 'failed'
          item.error = err.message
          item.ok = !required
        }
        results.push(item)
        if (!item.ok) missing.push(name)
        continue
      }
      const command = check.kind === 'command'
        ? (typeof spec === 'string' ? spec : String(spec.command))
        : String(spec)
      const res = await runProbe(command)
      item.healthcheck = command
      item.code = res.code
      item.output = redactSecrets(tail(res.output), secrets)
      if (res.code === 0) item.status = 'healthy'
      else {
        item.status = 'failed'
        item.ok = !required
      }
    }
    results.push(item)
    if (!item.ok) missing.push(name)
  }

  for (const [index, permission] of (envObj.permissions ?? []).entries()) {
    const name = typeof permission === 'string'
      ? permission
      : (String(permission?.name ?? '').trim() || `permission[${index}]`)
    const required = typeof permission === 'object' ? permission?.required !== false : true
    const item = { kind: 'permission', name, required, status: 'declared', ok: true }
    if (typeof permission === 'object' && permission?.probe) {
      const res = await runProbe(String(permission.probe))
      item.probe_command = String(permission.probe)
      item.probe_code = res.code
      item.probe_output = redactSecrets(tail(res.output), secrets)
      item.status = res.code === 0 ? 'granted' : 'failed'
      item.ok = res.code === 0 || !required
    }
    results.push(item)
    if (!item.ok) missing.push(name)
  }

  // Fallback B-07: introspección read-only configurada por el proyecto
  // (comando o tool MCP). Su salida queda como evidencia para QA; los secretos
  // se redactan y nunca se persiste el valor de una credencial.
  if (introspection && typeof introspection === 'object' && introspection.enabled !== false &&
    (introspection.mcp || String(introspection.command ?? '').trim())) {
    const item = { kind: 'introspection', name: 'qa.introspection', required: true, status: 'declared', ok: true }
    const spec = introspection.mcp
      ? { kind: 'mcp', server: introspection.mcp.server, tool: introspection.mcp.tool, args: introspection.mcp.args ?? {}, timeout_ms: introspection.timeout_ms }
      : { kind: 'command', command: introspection.command, timeout_ms: introspection.timeout_ms }
    const check = validateHealthcheckSpec(spec)
    if (!check.ok) {
      item.status = 'declared_invalid'
      item.error = check.errors.join('; ')
      item.ok = false
    } else if (check.kind === 'mcp') {
      item.probe = `mcp:${spec.server}/${spec.tool}`
      try {
        const res = await callMcpTool({
          cwd,
          serverName: String(spec.server),
          toolName: String(spec.tool),
          args: spec.args ?? {},
          mode: 'read',
          timeoutMs: Number(introspection.timeout_ms) > 0 ? Number(introspection.timeout_ms) : null,
        })
        item.status = res.isError ? 'failed' : 'ok'
        item.ok = !res.isError
        item.output = redactSecrets(tail(toolResultText(res)), secrets)
      } catch (err) {
        item.status = 'failed'
        item.error = err.message
        item.ok = false
      }
    } else {
      item.probe = String(spec.command)
      const res = await runProbe(String(spec.command), Number(introspection.timeout_ms) > 0 ? Number(introspection.timeout_ms) : timeoutMs)
      item.code = res.code
      item.output = redactSecrets(tail(res.output), secrets)
      item.status = res.code === 0 ? 'ok' : 'failed'
      item.ok = res.code === 0
    }
    results.push(item)
    if (!item.ok) missing.push(item.name)
  }

  // Catálogo MCP automático: metadata de tools de todos los servers
  // configurados y disponibles. No invoca tools de negocio, no guarda datos y
  // es best-effort: un server caído no bloquea el preflight.
  let mcpCatalog = []
  if (catalog) {
    try {
      const { listMcpCatalog } = await import('../mcp/broker.js')
      mcpCatalog = await listMcpCatalog({
        cwd,
        timeoutMs: Number(catalogTimeoutMs) > 0 ? Number(catalogTimeoutMs) : null,
        maxTools: Number(maxTools) > 0 ? Number(maxTools) : 100,
        maxSchemaChars: Number(maxSchemaChars) > 0 ? Number(maxSchemaChars) : 1500,
      })
    } catch {
      mcpCatalog = []
    }
  }

  return {
    ok: results.every(item => item.ok !== false),
    skipped: false,
    results,
    missing,
    unverified,
    mcp_catalog: mcpCatalog,
  }
}
