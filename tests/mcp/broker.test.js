import { join } from 'path'
import { fileURLToPath } from 'url'
import {
  listMcpServers,
  listMcpTools,
  callMcpTool,
  toolMatches,
  toolAccess,
  checkMcpServers,
} from '../../src/mcp/broker.js'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const FIXTURE = join(__dirname, 'fixtures', 'mock-mcp-server.js')

function harness() {
  return {
    mcp: {
      servers: {
        mock: {
          transport: 'stdio',
          command: process.execPath,
          args: [FIXTURE],
          timeout_ms: 3000,
          allowed_tools: ['get_*', 'list_*', 'create_*'],
          read_only_tools: ['get_*', 'list_*'],
          allow_write: false,
        },
        writer: {
          transport: 'stdio',
          command: process.execPath,
          args: [FIXTURE],
          timeout_ms: 3000,
          allowed_tools: ['get_*', 'list_*', 'create_*'],
          read_only_tools: ['get_*', 'list_*'],
          allow_write: true,
        },
      },
    },
  }
}

describe('MCP broker', () => {
  test('glob patterns y clasificación read/write/blocked', () => {
    expect(toolMatches(['get_*'], 'get_record')).toBe(true)
    expect(toolMatches(['get_*'], 'create_record')).toBe(false)
    const srv = { allowed_tools: ['get_*', 'create_*'], read_only_tools: ['get_*'] }
    expect(toolAccess(srv, 'get_record')).toBe('read')
    expect(toolAccess(srv, 'create_record')).toBe('write')
    expect(toolAccess(srv, 'delete_record')).toBeNull()
  })

  test('listMcpServers y listMcpTools exponen metadata sin secretos', async () => {
    const h = harness()
    const servers = await listMcpServers({ cwd: process.cwd(), harness: h, mcpConfig: {} })
    expect(servers.map(s => s.name)).toEqual(['mock', 'writer'])
    const tools = await listMcpTools({ cwd: process.cwd(), serverName: 'mock', harness: h, mcpConfig: {} })
    expect(tools.tools.find(t => t.name === 'get_record').access).toBe('read')
    expect(tools.tools.find(t => t.name === 'create_record').access).toBe('write')
  })

  test('call read-only permite get y bloquea create/blocked sin tocar allow_write', async () => {
    const h = harness()
    const res = await callMcpTool({
      cwd: process.cwd(), harness: h, mcpConfig: {}, serverName: 'mock',
      toolName: 'get_record', args: { id: 'X' }, mode: 'read', telemetry: false,
    })
    expect(res.isError).toBe(false)
    expect(res.result.structuredContent).toEqual({ ok: true, id: 'X' })

    await expect(callMcpTool({
      cwd: process.cwd(), harness: h, mcpConfig: {}, serverName: 'mock',
      toolName: 'create_record', args: {}, mode: 'read', telemetry: false,
    })).rejects.toThrow(/no es read-only/)

    await expect(callMcpTool({
      cwd: process.cwd(), harness: h, mcpConfig: {}, serverName: 'mock',
      toolName: 'delete_record', args: {}, mode: 'read', telemetry: false,
    })).rejects.toThrow(/allowed_tools/)
  })

  test('doctor --deep: checkMcpServers valida tools/list y reporta error de config sin secretos', async () => {
    const h = harness()
    const ok = await checkMcpServers({ cwd: process.cwd(), harness: h, mcpConfig: {} })
    const mock = ok.find(item => item.name === 'mock')
    expect(mock).toMatchObject({ ok: true, transport: 'stdio', tool_count: 3, read_count: 2, write_count: 1 })

    const bad = await checkMcpServers({
      cwd: process.cwd(),
      harness: { mcp: { servers: { roto: { transport: 'stdio', command: process.execPath, args: [FIXTURE], env: { TOKEN: '${mcp:roto.token}' } } } } },
      mcpConfig: {},
    })
    expect(bad[0].ok).toBe(false)
    expect(bad[0].error).toMatch(/mcp\.config\.json: roto\.token/)
  })

  test('telemetría MCP persiste hashes sin args/result crudos en .harness/telemetry/mcp.jsonl', async () => {
    const { mkdtempSync, readFileSync, rmSync, existsSync } = await import('fs')
    const { tmpdir } = await import('os')
    const { join } = await import('path')
    const { mcpTelemetryPath } = await import('../../src/mcp/broker.js')
    const dir = mkdtempSync(join(tmpdir(), 'harness-mcp-telemetry-'))
    try {
      const h = harness()
      await callMcpTool({
        cwd: dir, harness: h, mcpConfig: {}, serverName: 'mock',
        toolName: 'get_record', args: { id: 'VALOR-SENSIBLE-XYZ' }, mode: 'read',
      })
      const file = mcpTelemetryPath(dir)
      expect(existsSync(file)).toBe(true)
      const raw = readFileSync(file, 'utf8')
      const entry = JSON.parse(raw.trim().split('\n').pop())
      expect(entry).toMatchObject({
        server: 'mock', tool: 'get_record', access: 'read', mode: 'read',
        is_error: false,
      })
      expect(entry.args_hash).toMatch(/^[a-f0-9]{64}$/)
      expect(entry.result_hash).toMatch(/^[a-f0-9]{64}$/)
      expect(typeof entry.duration_ms).toBe('number')
      expect(raw).not.toContain('VALOR-SENSIBLE-XYZ')
      expect(raw).not.toContain('R-1')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('exec requiere allow_write=true y tool clasificada write', async () => {
    const h = harness()
    await expect(callMcpTool({
      cwd: process.cwd(), harness: h, mcpConfig: {}, serverName: 'mock',
      toolName: 'create_record', args: { id: '1' }, mode: 'write', telemetry: false,
    })).rejects.toThrow(/allow_write=false/)

    const ok = await callMcpTool({
      cwd: process.cwd(), harness: h, mcpConfig: {}, serverName: 'writer',
      toolName: 'create_record', args: { id: '1' }, mode: 'write', telemetry: false,
    })
    expect(ok.access).toBe('write')
    expect(ok.result.structuredContent).toEqual({ created: true, id: '1' })

    await expect(callMcpTool({
      cwd: process.cwd(), harness: h, mcpConfig: {}, serverName: 'writer',
      toolName: 'get_record', args: {}, mode: 'write', telemetry: false,
    })).rejects.toThrow(/read-only/)
  })
})
