import { join } from 'path'
import { createMcpClient } from '../../src/mcp/client.js'
import { resolveMcpRefs, resolveServerConfig } from '../../src/mcp/config.js'
import { fileURLToPath } from 'url'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const FIXTURE = join(__dirname, 'fixtures', 'mock-mcp-server.js')

function server(extra = {}) {
  return {
    transport: 'stdio',
    command: process.execPath,
    args: [FIXTURE],
    timeout_ms: 3000,
    allowed_tools: ['get_*', 'list_*', 'create_*'],
    read_only_tools: ['get_*', 'list_*'],
    allow_write: false,
    ...extra,
  }
}

describe('MCP config refs', () => {
  test('resuelve ${env:..} y ${mcp:..} y falla claro si falta', () => {
    const out = resolveMcpRefs({
      url: 'http://x',
      headers: { Authorization: 'Bearer ${mcp:crm.token}', 'X-Env': '${env:MY_MCP_ENV}' },
    }, { env: { MY_MCP_ENV: 'envval' }, mcp: { crm: { token: 'secret-val' } } })
    expect(out.headers.Authorization).toBe('Bearer secret-val')
    expect(out.headers['X-Env']).toBe('envval')
    // Ref mcp cuyo valor contiene una ref env (caso wizard con Bearer ${env:..})
    const nested = resolveMcpRefs(
      { headers: { Authorization: '${mcp:servers.crm.headers.Authorization}' } },
      {
        env: { TWENTY_API_TOKEN: 'tok-env' },
        mcp: { servers: { crm: { headers: { Authorization: 'Bearer ${env:TWENTY_API_TOKEN}' } } } },
      }
    )
    expect(nested.headers.Authorization).toBe('Bearer tok-env')
    expect(() => resolveMcpRefs('${env:SELF}', { env: { SELF: '${env:SELF}' } })).toThrow(/recursiva/)
    expect(() => resolveMcpRefs('${mcp:missing.key}', { mcp: {} })).toThrow(/mcp\.config\.json/)
    expect(() => resolveMcpRefs('${env:NOPE_X}', { env: {} })).toThrow(/MY_MCP_ENV|NOPE_X/)
  })

  test('resolveServerConfig exige command/url según transporte', () => {
    expect(() => resolveServerConfig({ mcp: { servers: { a: { transport: 'stdio' } } } }, {}, 'a')).toThrow(/command/)
    expect(() => resolveServerConfig({ mcp: { servers: { b: { transport: 'http' } } } }, {}, 'b')).toThrow(/url/)
    expect(resolveServerConfig({ mcp: { servers: { c: { transport: 'http', url: 'http://x' } } } }, {}, 'c').url).toBe('http://x')
  })
})

describe('MCP client stdio', () => {
  test('initialize + tools/list + tools/call', async () => {
    const client = createMcpClient(server(), { env: process.env })
    try {
      const tools = await client.listTools()
      expect(tools.map(t => t.name)).toEqual(['get_record', 'list_records', 'create_record'])
      const result = await client.callTool('get_record', { id: 'R-1' })
      expect(result.structuredContent).toEqual({ ok: true, id: 'R-1' })
    } finally {
      client.close()
    }
  })

  test('propaga error de tool y timeout', async () => {
    const client = createMcpClient(server({ timeout_ms: 200 }), { env: process.env })
    try {
      await expect(client.callTool('get_record', { delay_ms: 1000 })).rejects.toThrow(/timeout/i)
    } finally {
      client.close()
    }
    const client2 = createMcpClient(server(), { env: process.env })
    try {
      await expect(client2.callTool('desconocida', {})).rejects.toThrow(/MCP error/)
    } finally {
      client2.close()
    }
  })
})
