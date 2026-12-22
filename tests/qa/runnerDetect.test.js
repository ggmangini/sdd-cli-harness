import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { detectRunner, resolveRunner } from '../../src/qa/runnerDetect.js'

function tmp() {
  return mkdtempSync(join(tmpdir(), 'harness-runner-'))
}

describe('detectRunner (M19.1)', () => {
  test('override explícito gana', async () => {
    const dir = tmp()
    try {
      const r = await detectRunner({ cwd: dir, config: { qa: { runner: { command: 'pnpm test' } } } })
      expect(r.status).toBe('ok')
      expect(r.chosen.command).toBe('pnpm test')
      expect(r.chosen.source).toBe('harness.config.json')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('package.json scripts.test', async () => {
    const dir = tmp()
    try {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'jest' }, devDependencies: { jest: '1' } }))
      const r = await detectRunner({ cwd: dir, config: {} })
      expect(r.chosen.command).toBe('npm run test')
      expect(r.chosen.select.by_name).toContain('jest')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('go.mod → go test', async () => {
    const dir = tmp()
    try {
      writeFileSync(join(dir, 'go.mod'), 'module x')
      const r = await detectRunner({ cwd: dir, config: {} })
      expect(r.chosen.command).toBe('go test ./...')
      expect(r.chosen.result_format).toBe('go-json')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('sin evidencia → ambiguous', async () => {
    const dir = tmp()
    try {
      const r = await detectRunner({ cwd: dir, config: {} })
      expect(r.status).toBe('ambiguous')
      expect(r.chosen).toBeNull()
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('multi-ecosistema sin agregador → ambiguous', async () => {
    const dir = tmp()
    try {
      writeFileSync(join(dir, 'go.mod'), 'module x')
      writeFileSync(join(dir, 'pom.xml'), '<project/>')
      const r = await detectRunner({ cwd: dir, config: {} })
      expect(r.status).toBe('ambiguous')
      expect(r.candidates.length).toBeGreaterThanOrEqual(2)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('resolveRunner (M18.3)', () => {
  test('resuelve command/timeout desde config', () => {
    const r = resolveRunner({ config: { qa: { runner: { command: 'npm test', timeout_ms: 42000, result_file: 'r.xml', result_format: 'junit' } } } })
    expect(r.command).toBe('npm test')
    expect(r.timeout_ms).toBe(42000)
    expect(r.result_file).toBe('r.xml')
    expect(r.result_format).toBe('junit')
    expect(r.command_resolved).toBe(true)
  })

  test('sin valor ni fallback → command null (consumidor decide)', () => {
    const r = resolveRunner({ config: {} })
    expect(r.command).toBeNull()
    expect(r.command_resolved).toBe(false)
  })

  test('fallback documentado aplica cuando no hay config/perfil', () => {
    const r = resolveRunner({ config: {}, fallback: { command: 'npm test', timeout_ms: 60000 } })
    expect(r.command).toBe('npm test')
    expect(r.timeout_ms).toBe(60000)
  })
})
