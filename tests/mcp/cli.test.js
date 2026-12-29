import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join, dirname } from 'path'
import { spawnSync } from 'child_process'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const BIN = join(__dirname, '..', '..', 'bin', 'harness.js')
const FIXTURE = join(__dirname, 'fixtures', 'mock-mcp-server.js')

describe('CLI harness mcp', () => {
  test('list/tools/call read-only y bloqueo de write en call', () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-mcp-cli-'))
    try {
      writeFileSync(join(dir, 'harness.config.json'), JSON.stringify({
        project: { name: 't' },
        jira: {},
        mcp: { servers: {
          mock: {
            transport: 'stdio', command: process.execPath, args: [FIXTURE], timeout_ms: 3000,
            allowed_tools: ['get_*', 'list_*', 'create_*'],
            read_only_tools: ['get_*', 'list_*'],
            allow_write: false,
          },
        } },
      }))
      const run = (...args) => spawnSync(process.execPath, [BIN, 'mcp', ...args], {
        cwd: dir, encoding: 'utf8', env: { ...process.env, HARNESS_NO_SPAWN: '1' },
      })

      const list = run('list', '--json')
      expect(list.status).toBe(0)
      expect(JSON.parse(list.stdout).map(s => s.name)).toEqual(['mock'])

      const tools = run('tools', 'mock', '--json')
      expect(tools.status).toBe(0)
      const parsedTools = JSON.parse(tools.stdout)
      expect(parsedTools.tools.find(t => t.name === 'get_record').access).toBe('read')
      expect(parsedTools.tools.find(t => t.name === 'create_record').access).toBe('write')

      const call = run('call', 'mock', 'get_record', '--args', '{"id":"R-1"}', '--json')
      expect(call.status).toBe(0)
      const payload = JSON.parse(call.stdout)
      expect(payload.result.structuredContent).toEqual({ ok: true, id: 'R-1' })

      // CLI-5: comillas externas literales (PowerShell) se toleran una vez.
      const quoted = run('call', 'mock', 'get_record', '--args', "'{\"id\":\"R-2\"}'", '--json')
      expect(quoted.status).toBe(0)
      expect(JSON.parse(quoted.stdout).result.structuredContent).toEqual({ ok: true, id: 'R-2' })

      // CLI-5: error accionable con --args-file.
      const invalid = run('call', 'mock', 'get_record', '--args', '{nope}', '--json')
      expect(invalid.status).toBe(1)
      expect(invalid.stdout).toMatch(/--args-file/)

      // CLI-5: --args-file funciona para JSON complejo.
      writeFileSync(join(dir, 'args.json'), JSON.stringify({ id: 'R-3' }))
      const fromFile = run('call', 'mock', 'get_record', '--args-file', 'args.json', '--json')
      expect(fromFile.status).toBe(0)
      expect(JSON.parse(fromFile.stdout).result.structuredContent).toEqual({ ok: true, id: 'R-3' })

      const denied = run('call', 'mock', 'create_record', '--args', '{}')
      expect(denied.status).toBe(1)
      expect(denied.stdout).toMatch(/no es read-only/)

      const execDenied = run('exec', 'mock', 'create_record', '--args', '{}')
      expect(execDenied.status).toBe(1)
      expect(execDenied.stdout).toMatch(/allow_write/)

      // doctor --deep resuelve server + tools/list
      writeFileSync(join(dir, 'mcp.config.json'), JSON.stringify({
        jira: { base_url: 'http://127.0.0.1:1', email: 'e2e@example.com', token: 'x' },
      }))
      const deep = spawnSync(process.execPath, [BIN, 'doctor', '--deep'], {
        cwd: dir, encoding: 'utf8', env: { ...process.env, HARNESS_NO_SPAWN: '1' },
      })
      expect(deep.stdout).toMatch(/mcp\.mock \[stdio\]: 3 tool\(s\)/)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
