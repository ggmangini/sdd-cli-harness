import { spawn } from 'child_process'

// ─── Cliente MCP mínimo (JSON-RPC 2.0) ───────────────────────────────────────
// Soporta stdio (newline-delimited JSON) y HTTP JSON/SSE. Sin dependencias
// externas para no acoplar el CLI a un SDK. Cada operación abre/cierra su
// cliente: determinismo y sin procesos huérfanos.

const DEFAULT_TIMEOUT_MS = 30_000
export const MCP_PROTOCOL_VERSION = '2024-11-05'

function withTimeout(promise, ms, label) {
  let timer = null
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`MCP timeout (${ms}ms): ${label}`)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

function createStdioTransport(server, { env = process.env } = {}) {
  const child = spawn(server.command, server.args ?? [], {
    cwd: server.cwd ?? undefined,
    env: { ...env, ...(server.env ?? {}) },
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: false,
    windowsHide: true,
  })
  const pending = new Map()
  let seq = 0
  let stderr = ''
  let closed = false
  let buffer = ''
  const flushLine = (line) => {
    const text = line.trim()
    if (!text) return
    let msg
    try { msg = JSON.parse(text) } catch { return }
    if (msg && msg.id !== undefined && pending.has(msg.id)) {
      const p = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) p.reject(new Error(`MCP error ${msg.error.code ?? ''}: ${msg.error.message ?? 'unknown'}`))
      else p.resolve(msg.result)
    }
  }
  child.stdout.on('data', chunk => {
    buffer += chunk.toString('utf8')
    let idx
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx)
      buffer = buffer.slice(idx + 1)
      flushLine(line)
    }
  })
  child.stderr.on('data', chunk => {
    stderr = (stderr + chunk.toString('utf8')).slice(-2000)
  })
  const failAll = (err) => {
    for (const p of pending.values()) p.reject(err)
    pending.clear()
  }
  child.on('error', err => failAll(new Error(`MCP spawn "${server.command}": ${err.message}`)))
  child.on('exit', (code) => {
    closed = true
    if (pending.size > 0) {
      failAll(new Error(`MCP server cerró (code ${code})${stderr ? `: ${stderr.trim().slice(-300)}` : ''}`))
    }
  })
  return {
    request(method, params, timeoutMs = DEFAULT_TIMEOUT_MS) {
      const id = ++seq
      return new Promise((resolve, reject) => {
        if (closed) return reject(new Error('MCP server cerrado'))
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new Error(`MCP timeout (${timeoutMs}ms): ${method}`))
        }, timeoutMs)
        pending.set(id, {
          resolve: (value) => { clearTimeout(timer); resolve(value) },
          reject: (err) => { clearTimeout(timer); reject(err) },
        })
        try {
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: params ?? {} }) + '\n')
        } catch (err) {
          pending.delete(id)
          clearTimeout(timer)
          reject(err)
        }
      })
    },
    notify(method, params) {
      try {
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params: params ?? {} }) + '\n')
      } catch { /* best-effort */ }
    },
    close() {
      try { child.stdin.end() } catch { /* noop */ }
      try { child.kill() } catch { /* noop */ }
    },
  }
}

function parseSseJson(text, wantId) {
  let found = null
  for (const block of String(text ?? '').split(/\r?\n\r?\n/)) {
    const dataLines = block.split(/\r?\n/)
      .filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trim())
    if (dataLines.length === 0) continue
    try {
      const msg = JSON.parse(dataLines.join('\n'))
      if (wantId === undefined || msg.id === wantId) found = msg
    } catch { /* ignorar evento no JSON */ }
  }
  return found
}

function createHttpTransport(server, { fetchImpl = fetch } = {}) {
  let seq = 0
  let sessionId = null
  const post = async (payload, timeoutMs) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetchImpl(server.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
          ...(server.headers ?? {}),
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      })
      const sid = res.headers?.get?.('mcp-session-id')
      if (sid) sessionId = sid
      const text = await res.text()
      if (!res.ok) throw new Error(`MCP HTTP ${res.status}: ${text.slice(0, 200)}`)
      if (!text.trim()) return null
      const type = res.headers?.get?.('content-type') ?? ''
      if (type.includes('text/event-stream') || /^event:|^data:/m.test(text)) {
        return parseSseJson(text, payload.id)
      }
      try { return JSON.parse(text) } catch { return null }
    } catch (err) {
      if (err?.name === 'AbortError') throw new Error(`MCP timeout (${timeoutMs}ms): ${payload.method}`)
      throw err
    } finally {
      clearTimeout(timer)
    }
  }
  return {
    async request(method, params, timeoutMs = DEFAULT_TIMEOUT_MS) {
      const id = ++seq
      const msg = await post({ jsonrpc: '2.0', id, method, params: params ?? {} }, timeoutMs)
      if (!msg) throw new Error(`MCP HTTP sin respuesta JSON para ${method}`)
      if (msg.error) throw new Error(`MCP error ${msg.error.code ?? ''}: ${msg.error.message ?? 'unknown'}`)
      return msg.result
    },
    async notify(method, params) {
      await post({ jsonrpc: '2.0', method, params: params ?? {} }, DEFAULT_TIMEOUT_MS).catch(() => null)
    },
    close() {},
  }
}

export function createMcpClient(server, options = {}) {
  const transportName = server.transport ?? 'stdio'
  const transport = transportName === 'http'
    ? createHttpTransport(server, options)
    : createStdioTransport(server, options)
  const timeoutMs = Number(server.timeout_ms) > 0 ? Number(server.timeout_ms) : DEFAULT_TIMEOUT_MS
  let initialized = false
  const client = {
    async connect() {
      if (initialized) return client
      await withTimeout(transport.request('initialize', {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'harness-sdd-cli', version: '1.0.0' },
      }, timeoutMs), timeoutMs + 100, 'initialize')
      await transport.notify('notifications/initialized', {})
      initialized = true
      return client
    },
    async listTools() {
      await client.connect()
      const result = await withTimeout(transport.request('tools/list', {}, timeoutMs), timeoutMs + 100, 'tools/list')
      return Array.isArray(result?.tools) ? result.tools : []
    },
    async callTool(name, args = {}) {
      await client.connect()
      return withTimeout(
        transport.request('tools/call', { name, arguments: args ?? {} }, timeoutMs),
        timeoutMs + 100,
        `tools/call ${name}`
      )
    },
    close() {
      try { transport.close() } catch { /* noop */ }
    },
  }
  return client
}
