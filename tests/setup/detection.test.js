import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  detectDatabaseFromCompose,
  detectDatabasesFromCompose,
  detectServiceFromCompose,
  detectTokenEnvFromEnvExample,
  detectApiUrlFromEnvExample,
  detectQaEnvironment,
  detectRunnerSelect,
  detectCoverageFile,
  detectProjectDocs,
} from '../../src/setup/detection.js'

function tmp() {
  return mkdtempSync(join(tmpdir(), 'harness-detect-'))
}

describe('detectores puros (F7.1)', () => {
  test('database y service desde compose', () => {
    const compose = 'services:\n  api:\n    image: postgres:15\n'
    expect(detectDatabaseFromCompose(compose)).toBe('postgres')
    expect(detectDatabasesFromCompose(compose)).toEqual(['postgres'])
    expect(detectServiceFromCompose(compose)).toBe('api')
    expect(detectDatabaseFromCompose('services:\n  x:\n    image: nginx')).toBeNull()
  })

  test('token_env y api_url desde .env.example', () => {
    const env = 'PATH=x\nHARNESS_API_TOKEN=secret\nAPI_URL=http://localhost:3000\n'
    expect(detectTokenEnvFromEnvExample(env)).toBe('HARNESS_API_TOKEN')
    expect(detectApiUrlFromEnvExample(env)).toBe('http://localhost:3000')
    expect(detectTokenEnvFromEnvExample('PATH=x')).toBeNull()
  })
})

describe('detectQaEnvironment (F7.1)', () => {
  test('single: compose + .env.example', async () => {
    const dir = tmp()
    try {
      writeFileSync(join(dir, 'docker-compose.yml'), 'services:\n  app:\n    image: postgres:15\n')
      writeFileSync(join(dir, '.env.example'), 'API_URL=http://localhost:3000\nHARNESS_API_TOKEN=x\n')
      const r = await detectQaEnvironment(dir)
      expect(r.status).toBe('single')
      expect(r.values).toMatchObject({ database: 'postgres', service: 'app', container: 'app', api_url: 'http://localhost:3000', token_env: 'HARNESS_API_TOKEN' })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('multiple: dos DBs en compose → no se aplica', async () => {
    const dir = tmp()
    try {
      writeFileSync(join(dir, 'docker-compose.yml'), 'services:\n  a:\n    image: postgres:15\n  b:\n    image: mysql:8\n')
      const r = await detectQaEnvironment(dir)
      expect(r.status).toBe('multiple')
      expect(r.candidates.length).toBeGreaterThanOrEqual(2)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('none sin señales', async () => {
    const dir = tmp()
    try {
      expect((await detectQaEnvironment(dir)).status).toBe('none')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('docs propios (setup)', () => {
  test('detectProjectDocs devuelve solo contratos faltantes', async () => {
    const dir = tmp()
    try {
      mkdirSync(join(dir, 'docs'), { recursive: true })
      writeFileSync(join(dir, 'docs', 'runbook.md'), '# Runbook operativo\n', 'utf8')
      writeFileSync(join(dir, 'docs', 'specs.md'), '# Base\n', 'utf8')
      const result = await detectProjectDocs(dir, {
        doc_contracts: { 'docs/runbook.md': { purpose: 'Ya existe' } },
        context_docs_by_role: { qa: ['docs/runbook.md'] },
      })
      expect(result.files).toEqual(['docs/runbook.md', 'docs/specs.md'])
      expect(result.missing).toEqual({})
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('select y coverage (F7.1)', () => {
  test('detectRunnerSelect', () => {
    expect(detectRunnerSelect({ select: { by_name: 'npx jest -t {name}', by_file: null } })).toEqual({ by_name: 'npx jest -t {name}', by_file: null })
    expect(detectRunnerSelect(null)).toBeNull()
  })

  test('detectCoverageFile', async () => {
    const dir = tmp()
    try {
      mkdirSync(join(dir, 'coverage'), { recursive: true })
      writeFileSync(join(dir, 'coverage', 'lcov.info'), 'LF:1\n')
      expect(await detectCoverageFile(dir)).toEqual({ file: 'coverage/lcov.info', format: 'lcov' })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
