import { runEnvironmentPreflight, redactSecrets } from '../../src/qa/environmentPreflight.js'
import { validateHealthcheckSpec } from '../../src/qa/probeSpec.js'
import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { fileURLToPath } from 'url'

describe('environment preflight', () => {
  test('valida credenciales/servicios sin exponer secretos', async () => {
    const secret = 'super-secret-token-value'
    const discovery = {
      environment: {
        services: [{ name: 'svc', required: true, healthcheck: 'node -e "process.exit(0)"' }],
        credentials: [{ name: 'TEST_PREFLIGHT_TOKEN', required: true, how_provided: 'env' }],
        permissions: [], fixtures: [], resources: [],
      },
    }
    const ok = await runEnvironmentPreflight({
      discovery,
      cwd: process.cwd(),
      env: { ...process.env, TEST_PREFLIGHT_TOKEN: secret },
    })
    expect(ok.ok).toBe(true)
    expect(JSON.stringify(ok)).not.toContain(secret)
    expect(ok.results.find(r => r.kind === 'credential').status).toBe('opaque')
    expect(ok.results.find(r => r.kind === 'service').status).toBe('healthy')
  })

  test('credencial requerida ausente sin probe queda unverified (no bloquea); healthcheck fallido bloquea', async () => {
    const discovery = {
      environment: {
        services: [{ name: 'svc', required: true, healthcheck: 'node -e "process.exit(3)"' }],
        credentials: [{ name: 'TEST_PREFLIGHT_MISSING', required: true, how_provided: 'env' }],
        permissions: [], fixtures: [], resources: [],
      },
    }
    const env = { ...process.env }
    delete env.TEST_PREFLIGHT_MISSING
    const res = await runEnvironmentPreflight({ discovery, cwd: process.cwd(), env })
    expect(res.ok).toBe(false)
    expect(res.missing).toEqual(['svc'])
    expect(res.unverified).toEqual(['TEST_PREFLIGHT_MISSING'])
    expect(res.results.find(r => r.name === 'TEST_PREFLIGHT_MISSING'))
      .toMatchObject({ status: 'unverified', ok: true, required: true, how_provided: 'env' })
  })

  test('credencial requerida ausente con probe fallido bloquea; con probe OK verifica', async () => {
    const env = { ...process.env }
    delete env.TEST_PREFLIGHT_PROBE
    const failed = await runEnvironmentPreflight({
      discovery: { environment: {
        services: [],
        credentials: [{
          name: 'TEST_PREFLIGHT_PROBE', required: true, how_provided: 'secret',
          probe: 'node -e "process.exit(1)"',
        }],
        permissions: [], fixtures: [], resources: [],
      } },
      cwd: process.cwd(),
      env,
    })
    expect(failed.ok).toBe(false)
    expect(failed.results.find(r => r.kind === 'credential'))
      .toMatchObject({ status: 'probe_failed', ok: false })

    const verified = await runEnvironmentPreflight({
      discovery: { environment: {
        services: [],
        credentials: [{
          name: 'TEST_PREFLIGHT_PROBE', required: true, how_provided: 'secret',
          probe: 'node -e "process.exit(0)"',
        }],
        permissions: [], fixtures: [], resources: [],
      } },
      cwd: process.cwd(),
      env,
    })
    expect(verified.ok).toBe(true)
    expect(verified.results.find(r => r.kind === 'credential'))
      .toMatchObject({ status: 'verified', ok: true })
  })

  test('redactSecrets reemplaza el valor', () => {
    expect(redactSecrets('token=abc12345', ['abc12345'])).toBe('token=[REDACTED]')
  })

  test('B-02: validateHealthcheckSpec exige comando/objeto válido y sin placeholders', () => {
    expect(validateHealthcheckSpec('node health.js').ok).toBe(true)
    expect(validateHealthcheckSpec('<cmd>').ok).toBe(false)
    expect(validateHealthcheckSpec({ kind: 'command', command: 'node health.js' }).ok).toBe(true)
    expect(validateHealthcheckSpec({ kind: 'mcp', server: 'crm', tool: 'health' }).ok).toBe(true)
    // {{...}} es sintaxis legítima de plantillas de plataforma (Go template, etc.)
    expect(validateHealthcheckSpec("docker inspect -f '{{.State.Running}}' twenty-db-1").ok).toBe(true)
    expect(validateHealthcheckSpec({ kind: 'command', command: 'echo {{x}}' }).ok).toBe(true)
    expect(validateHealthcheckSpec({ kind: 'mcp', server: '', tool: 'health' }).ok).toBe(false)
    expect(validateHealthcheckSpec({ kind: 'otro' }).ok).toBe(false)
  })

  test('B-07 fallback: qa.introspection command o mcp como evidencia read-only', async () => {
    const __dirname = fileURLToPath(new URL('.', import.meta.url))
    const fixture = join(__dirname, '..', 'mcp', 'fixtures', 'mock-mcp-server.js')
    const dir = mkdtempSync(join(tmpdir(), 'harness-preflight-intro-'))
    try {
      writeFileSync(join(dir, 'harness.config.json'), JSON.stringify({
        project: { name: 't' }, jira: {},
        mcp: { servers: { mock: {
          transport: 'stdio', command: process.execPath, args: [fixture], timeout_ms: 3000,
          allowed_tools: ['get_*'], read_only_tools: ['get_*'], allow_write: false,
        } } },
      }))
      const intro = await runEnvironmentPreflight({
        discovery: { environment: { not_applicable: true, reason: 'solo introspección' } },
        cwd: dir,
        introspection: { mcp: { server: 'mock', tool: 'get_record', args: { id: 'SCHEMA-1' } } },
      })
      expect(intro.ok).toBe(true)
      expect(intro.results.find(r => r.kind === 'introspection')).toMatchObject({
        name: 'qa.introspection', status: 'ok', ok: true,
      })
      expect(intro.results.find(r => r.kind === 'introspection').output).toContain('SCHEMA-1')

      const { HarnessConfigSchema } = await import('../../src/config/schema.js')
      expect(HarnessConfigSchema.safeParse({
        project: {}, jira: {}, qa: { introspection: { command: 'node -e "console.log(1)"' } },
      }).success).toBe(true)
      expect(HarnessConfigSchema.safeParse({
        project: {}, jira: {}, qa: { introspection: { enabled: true, timeout_ms: 5000 } },
      }).success).toBe(true)
      expect(HarnessConfigSchema.safeParse({ project: {}, jira: {}, qa: { introspection: {} } }).success).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }

    const cmd = await runEnvironmentPreflight({
      discovery: null, cwd: process.cwd(),
      introspection: { command: 'node -e "console.log(\'schema-ok\')"' },
    })
    expect(cmd.skipped).toBe(false)
    expect(cmd.ok).toBe(true)
    expect(cmd.results.find(r => r.kind === 'introspection').output).toContain('schema-ok')
  })

  test('B-02: healthcheck mcp read-only usa el broker y falla si la tool no es read-only', async () => {
    const __dirname = fileURLToPath(new URL('.', import.meta.url))
    const fixture = join(__dirname, '..', 'mcp', 'fixtures', 'mock-mcp-server.js')
    const dir = mkdtempSync(join(tmpdir(), 'harness-preflight-mcp-'))
    try {
      writeFileSync(join(dir, 'harness.config.json'), JSON.stringify({
        project: { name: 't' },
        jira: {},
        mcp: { servers: {
          mock: {
            transport: 'stdio', command: process.execPath, args: [fixture], timeout_ms: 3000,
            allowed_tools: ['get_*', 'create_*'], read_only_tools: ['get_*'], allow_write: false,
          },
        } },
      }))
      const discovery = {
        environment: {
          services: [
            { name: 'svc-ok', required: true, healthcheck: { kind: 'mcp', server: 'mock', tool: 'get_record', args: { id: '1' } } },
            { name: 'svc-write', required: true, healthcheck: { kind: 'mcp', server: 'mock', tool: 'create_record', args: {} } },
          ],
          credentials: [], permissions: [], fixtures: [], resources: [],
        },
      }
      const res = await runEnvironmentPreflight({ discovery, cwd: dir })
      expect(res.results.find(r => r.name === 'svc-ok').status).toBe('healthy')
      expect(res.results.find(r => r.name === 'svc-write').status).toBe('failed')
      expect(res.ok).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('catálogo MCP automático: metadata de tools sin invocar negocio y sin bloquear si un server falla', async () => {
    const __dirname = fileURLToPath(new URL('.', import.meta.url))
    const fixture = join(__dirname, '..', 'mcp', 'fixtures', 'mock-mcp-server.js')
    const dir = mkdtempSync(join(tmpdir(), 'harness-preflight-catalog-'))
    try {
      writeFileSync(join(dir, 'harness.config.json'), JSON.stringify({
        project: { name: 't' },
        jira: {},
        mcp: { servers: {
          mock: {
            transport: 'stdio', command: process.execPath, args: [fixture], timeout_ms: 3000,
            allowed_tools: ['get_*', 'list_*', 'create_*'],
            read_only_tools: ['get_*', 'list_*'], allow_write: false,
          },
          broken: {
            transport: 'stdio', command: process.execPath, args: ['-e', 'process.exit(1)'], timeout_ms: 1000,
            allowed_tools: ['*'], read_only_tools: [], allow_write: false,
          },
        } },
      }))
      const res = await runEnvironmentPreflight({
        discovery: null,
        cwd: dir,
        catalog: true,
        catalogTimeoutMs: 3000,
      })
      expect(res.ok).toBe(true)
      expect(res.skipped).toBe(false)
      const okEntry = res.mcp_catalog.find(e => e.server === 'mock')
      expect(okEntry.ok).toBe(true)
      expect(okEntry.tools.find(t => t.name === 'get_record')).toMatchObject({ access: 'read' })
      expect(okEntry.tools.find(t => t.name === 'create_record')).toMatchObject({ access: 'write' })
      expect(okEntry.tools[0].inputSchema).toBeTruthy()
      expect(JSON.stringify(res.mcp_catalog)).not.toContain('structuredContent')
      const brokenEntry = res.mcp_catalog.find(e => e.server === 'broken')
      expect(brokenEntry.ok).toBe(false)
      expect(res.missing).toEqual([])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
