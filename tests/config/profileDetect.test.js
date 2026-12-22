import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { detectRunnerCommand, buildDetectedProfile } from '../../src/config/profileDetect.js'

describe('detectRunnerCommand', () => {
  test('prefiere harness:test sobre test', () => {
    const e = detectRunnerCommand({ scripts: { 'harness:test': 'node t.js', test: 'jest' } })
    expect(e).toMatchObject({ value: 'npm run harness:test', mode: 'detected', source: 'package.json#scripts.harness:test' })
  })

  test('cae a scripts.test', () => {
    const e = detectRunnerCommand({ scripts: { test: 'jest' } })
    expect(e).toMatchObject({ value: 'npm run test', mode: 'detected', source: 'package.json#scripts.test' })
  })

  test('sin script de test → ambiguous (no inventa)', () => {
    const e = detectRunnerCommand({ scripts: {} })
    expect(e.mode).toBe('ambiguous')
    expect(e.value).toBeNull()
  })
})

describe('buildDetectedProfile', () => {
  test('detecta runner desde package.json cuando config no lo fija', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-profdet-'))
    try {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'jest' } }))
      const profile = await buildDetectedProfile({
        cwd: dir,
        config: {},
        hashes: { shared_sha256: 'sha256:abc', local_sha256: null },
      })
      expect(profile.entries['qa.runner.command']).toMatchObject({
        value: 'npm run test', mode: 'detected',
      })
      expect(profile.shared_sha256).toBe('sha256:abc')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('si config fija runner.command, NO lo duplica en el perfil (config gana)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-profdet-'))
    try {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'jest' } }))
      const profile = await buildDetectedProfile({
        cwd: dir,
        config: { qa: { runner: { command: 'pnpm test' } } },
        hashes: {},
      })
      expect(profile.entries['qa.runner.command']).toBeUndefined()
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('F7: con runner explícito, igual detecta select/entorno/coverage', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-profdet-'))
    try {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({
        scripts: { test: 'jest' },
        devDependencies: { jest: '29' },
      }))
      writeFileSync(join(dir, 'docker-compose.yml'), 'services:\n  app:\n    image: postgres:15\n')
      writeFileSync(join(dir, '.env.example'), 'API_URL=http://localhost:3000\nHARNESS_API_TOKEN=x\n')
      mkdirSync(join(dir, 'coverage'), { recursive: true })
      writeFileSync(join(dir, 'coverage', 'lcov.info'), 'LF:1\n')

      const profile = await buildDetectedProfile({
        cwd: dir,
        config: { qa: { runner: { command: 'pnpm test' } } },
        hashes: {},
      })
      const entries = profile.entries
      // runner.command explícito: no se duplica.
      expect(entries['qa.runner.command']).toBeUndefined()
      // pero el resto SÍ se detecta (ya no queda en 0 entradas).
      expect(entries['qa.runner.select.by_name']?.value).toContain('jest')
      expect(entries['qa.impact.select.by_file']?.value).toContain('jest')
      expect(entries['qa.environment.database']?.value).toBe('postgres')
      expect(entries['qa.environment.service']?.value).toBe('app')
      expect(entries['qa.environment.api_url']?.value).toBe('http://localhost:3000')
      expect(entries['qa.environment.token_env']?.value).toBe('HARNESS_API_TOKEN')
      expect(entries['qa.impact.coverage_file']?.value).toBe('coverage/lcov.info')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
