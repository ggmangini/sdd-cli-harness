#!/usr/bin/env node
// Mock MCP server (stdio, newline-delimited JSON-RPC) para tests del broker.
let buffer = ''
function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n')
}
function handle(msg) {
  if (!msg || msg.id === undefined) return
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'mock-mcp', version: '1.0.0' },
    } })
    return
  }
  if (msg.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: msg.id, result: { tools: [
      { name: 'get_record', description: 'Lee un registro', inputSchema: { type: 'object' } },
      { name: 'list_records', description: 'Lista registros', inputSchema: { type: 'object' } },
      { name: 'create_record', description: 'Crea un registro', inputSchema: { type: 'object' } },
    ] } })
    return
  }
  if (msg.method === 'tools/call') {
    const { name, arguments: args = {} } = msg.params ?? {}
    if (name === 'get_record') {
      if (args.delay_ms) {
        setTimeout(() => send({ jsonrpc: '2.0', id: msg.id, result: {
          content: [{ type: 'text', text: JSON.stringify({ ok: true, id: args.id ?? null }) }],
          structuredContent: { ok: true, id: args.id ?? null },
        } }), Number(args.delay_ms))
        return
      }
      if (args.fail) {
        send({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: 'tool failed' }] } })
        return
      }
      send({ jsonrpc: '2.0', id: msg.id, result: {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, id: args.id ?? null }) }],
        structuredContent: { ok: true, id: args.id ?? null },
      } })
      return
    }
    if (name === 'create_record') {
      send({ jsonrpc: '2.0', id: msg.id, result: {
        content: [{ type: 'text', text: JSON.stringify({ created: true, ...args }) }],
        structuredContent: { created: true, ...args },
      } })
      return
    }
    if (name === 'list_records') {
      send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: '[]' }], structuredContent: [] } })
      return
    }
    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `tool desconocida: ${name}` } })
    return
  }
  send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `method desconocido: ${msg.method}` } })
}
process.stdin.on('data', (chunk) => {
  buffer += chunk.toString('utf8')
  let idx
  while ((idx = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, idx).trim()
    buffer = buffer.slice(idx + 1)
    if (!line) continue
    try { handle(JSON.parse(line)) } catch { /* ignore */ }
  }
})
process.stdin.on('end', () => process.exit(0))
