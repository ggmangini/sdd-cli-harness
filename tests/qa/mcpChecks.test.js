import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { fileURLToPath } from 'url'
import { runMatrixChecks, evaluateMcpExpected, probeableMatrix } from '../../src/qa/matrixChecks.js'
import { validateQaMatrix } from '../../src/qa/artifactValidator.js'
import { QAMatrixSchema } from '../../src/config/schema.js'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const FIXTURE = join(__dirname, '..', 'mcp', 'fixtures', 'mock-mcp-server.js')

function makeDir() {
  const dir = mkdtempSync(join(tmpdir(), 'harness-mcp-check-'))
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
      writer: {
        transport: 'stdio', command: process.execPath, args: [FIXTURE], timeout_ms: 3000,
        allowed_tools: ['get_*', 'list_*', 'create_*'],
        read_only_tools: ['get_*', 'list_*'],
        allow_write: true,
      },
    } },
  }))
  return dir
}

describe('MCP native matrix checks', () => {
  test('schema: check.mcp válido; command+mcp juntos inválidos', () => {
    const good = QAMatrixSchema.safeParse({
      feature: 'P-1',
      automated_tests: [{
        name: 'AT-1', description: 'd', steps: 's', expected: 'e', artifact: 'obj', covers: ['R1.1'],
        checks: [{ kind: 'verify', mcp: { server: 'mock', tool: 'get_record', args: { id: '1' } }, expected: { json_path: 'id', equals: '1' } }],
      }],
      manual_tests: [],
    })
    expect(good.success).toBe(true)
    const both = QAMatrixSchema.safeParse({
      feature: 'P-1',
      automated_tests: [{
        name: 'AT-1', description: 'd', steps: 's', expected: 'e', artifact: 'obj', covers: ['R1.1'],
        checks: [{ command: 'echo x', mcp: { server: 'mock', tool: 'get_record' } }],
      }],
      manual_tests: [],
    })
    expect(both.success).toBe(false)
  })

  test('evaluateMcpExpected: subset, json_path/equals, text y regex', () => {
    const data = { ok: true, record: { id: 'R-1', tags: ['a', 'b'] } }
    expect(evaluateMcpExpected({ ok: true }, { data, text: JSON.stringify(data) }).ok).toBe(true)
    expect(evaluateMcpExpected({ json_path: 'record.id', equals: 'R-1' }, { data, text: 'x' }).ok).toBe(true)
    expect(evaluateMcpExpected({ json_path: 'record.id', equals: 'R-2' }, { data, text: 'x' }).ok).toBe(false)
    expect(evaluateMcpExpected({ json_path: 'record.tags', contains: ['a'] }, { data, text: 'x' }).ok).toBe(true)
    expect(evaluateMcpExpected({ text_contains: 'R-1' }, { data: null, text: 'hola R-1' }).ok).toBe(true)
    expect(evaluateMcpExpected({ is_error: true }, { isError: true, data: null, text: 'boom' }).ok).toBe(true)
    expect(evaluateMcpExpected(undefined, { isError: true, data: null, text: 'boom' }).ok).toBe(false)
  })

  test('runMatrixChecks ejecuta check MCP read-only y evalúa expected estructurado', async () => {
    const dir = makeDir()
    try {
      const matrix = {
        feature: 'P-1',
        automated_tests: [{
          name: 'AT-MCP', artifact: 'obj', type: 'live-api',
          read_only: true,
          checks: [{
            kind: 'verify',
            mcp: { server: 'mock', tool: 'get_record', args: { id: 'R-1' } },
            expected: { json_path: 'id', equals: 'R-1' },
          }],
        }],
        manual_tests: [],
      }
      const res = await runMatrixChecks(matrix, dir, { full: true })
      expect(res.failed).toBe(0)
      expect(res.checkDefects).toBe(0)
      expect(res.results[0].status).toBe('passed')
      expect(res.results[0].checks[0].mcp).toMatchObject({ server: 'mock', tool: 'get_record', mode: 'read' })

      const bad = {
        ...matrix,
        automated_tests: [{
          ...matrix.automated_tests[0],
          checks: [{
            kind: 'verify',
            mcp: { server: 'mock', tool: 'get_record', args: { id: 'R-1' } },
            expected: { json_path: 'id', equals: 'NO' },
          }],
        }],
      }
      const badRes = await runMatrixChecks(bad, dir, { full: true })
      expect(badRes.checkDefects).toBe(1)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('check MCP write mutante exige cleanup, no se probea y corre con allow_write', async () => {
    const dir = makeDir()
    try {
      const writeCheck = {
        name: 'AT-MCP-WRITE', artifact: 'obj', mutates: true,
        checks: [{
          kind: 'action',
          mcp: { server: 'writer', tool: 'create_record', args: { id: 'FIX-1' }, mode: 'write' },
          expected: { json_path: 'created', equals: true },
          cleanup_mcp: [{ server: 'writer', tool: 'create_record', args: { cleanup: true } }],
        }],
      }
      const matrix = { feature: 'P-1', automated_tests: [writeCheck], manual_tests: [] }
      expect(probeableMatrix(matrix).probeable).toBe(0)

      const res = await runMatrixChecks(matrix, dir, { full: true })
      expect(res.failed).toBe(0)
      expect(res.results[0].status).toBe('passed')

      const noCleanup = {
        feature: 'P-1',
        automated_tests: [{
          ...writeCheck,
          checks: [{ ...writeCheck.checks[0], cleanup_mcp: undefined }],
        }],
        manual_tests: [],
      }
      const invalid = validateQaMatrix(noCleanup, { cwd: dir })
      expect(invalid.join(' ')).toMatch(/no tiene cleanup ejecutable/)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
