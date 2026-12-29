import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  listMigrations,
  getMigration,
  detectPending,
  applyMigration,
  applyPending,
  readAppliedMigrations,
} from '../../src/migrations/registry.js'
import { configV1ToV2 } from '../../src/migrations/config-v1-to-v2.js'
import { setupPlanV1ToV2 } from '../../src/migrations/setup-plan-v1-to-v2.js'
import { localConfigForbidden } from '../../src/migrations/local-config-forbidden.js'
import { envFlatToMulti } from '../../src/migrations/env-flat-to-multi.js'
import { reuseNewToNewCode } from '../../src/migrations/reuse-new-to-new-code.js'
import { docContractsSync } from '../../src/migrations/doc-contracts-sync.js'
import { tcResultContract } from '../../src/migrations/tc-result-contract.js'
import { qaTokenEnvDefault } from '../../src/migrations/qa-token-env-default.js'
import { qaPhaseReorder } from '../../src/migrations/qa-phase-reorder.js'

function tmp() {
  return mkdtempSync(join(tmpdir(), 'harness-mig-'))
}
function writeJson(dir, rel, value) {
  const file = join(dir, rel)
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, JSON.stringify(value, null, 2))
}
function readJson(dir, rel) {
  return JSON.parse(readFileSync(join(dir, rel), 'utf8'))
}

describe('registry de migraciones', () => {
  test('lista las migraciones base con id/reversible', () => {
    const ids = listMigrations().map(m => m.id)
    expect(ids).toEqual(expect.arrayContaining([
      'config-v1-to-v2', 'setup-plan-v1-to-v2', 'local-config-forbidden', 'env-flat-to-multi',
      'qa-token-env-default',
    ]))
    expect(getMigration('config-v1-to-v2').reversible).toBe(true)
    expect(getMigration('no-existe')).toBeNull()
  })
})

describe('config-v1-to-v2', () => {
  test('eleva aliases y escribe config_version 2 (aditivo)', async () => {
    const dir = tmp()
    try {
      writeJson(dir, 'harness.config.json', { project: { name: 'x' }, qa: { test_command: 'npm test' } })
      expect(await configV1ToV2.detect(dir)).toBe(true)
      const r = await configV1ToV2.apply(dir)
      expect(r.applied).toBe(true)
      const raw = readJson(dir, 'harness.config.json')
      expect(raw.config_version).toBe(2)
      expect(raw.qa.runner.command).toBe('npm test')
      expect(raw.qa.test_command).toBe('npm test') // alias conservado (WP1)
      expect(await configV1ToV2.verify(dir)).toBe(true)
      expect(await configV1ToV2.detect(dir)).toBe(false) // ya migrado
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('setup-plan-v1-to-v2', () => {
  test('mueve proposal → sections.boundary y conserva decisions', async () => {
    const dir = tmp()
    try {
      writeJson(dir, '.harness/setup/plan.json', {
        version: 1,
        proposal: { base_branch: 'main' },
        decisions: { 'project.base_branch': { value: 'main', accepted: true } },
      })
      expect(await setupPlanV1ToV2.detect(dir)).toBe(true)
      await setupPlanV1ToV2.apply(dir)
      const raw = readJson(dir, '.harness/setup/plan.json')
      expect(raw.version).toBe(2)
      expect(raw.sections.boundary.base_branch).toBe('main')
      expect(raw.proposal).toBeUndefined()
      expect(raw.decisions['project.base_branch'].value).toBe('main')
      expect(await setupPlanV1ToV2.verify(dir)).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('local-config-forbidden', () => {
  test('remueve claves prohibidas y conserva las permitidas', async () => {
    const dir = tmp()
    try {
      writeJson(dir, 'harness.config.json', { project: { name: 'x' } })
      writeJson(dir, 'harness.config.local.json', {
        qa: { quality_reuse: 'repo', runner: { timeout_ms: 42000 } },
      })
      expect(await localConfigForbidden.detect(dir)).toBe(true)
      const r = await localConfigForbidden.apply(dir)
      expect(r.removed).toContain('qa.quality_reuse')
      const raw = readJson(dir, 'harness.config.local.json')
      expect(raw.qa.quality_reuse).toBeUndefined()
      expect(raw.qa.runner.timeout_ms).toBe(42000)
      expect(await localConfigForbidden.verify(dir)).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('sin claves prohibidas: no detecta', async () => {
    const dir = tmp()
    try {
      writeJson(dir, 'harness.config.json', { project: {} })
      writeJson(dir, 'harness.config.local.json', { qa: { runner: { timeout_ms: 1 } } })
      expect(await localConfigForbidden.detect(dir)).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('env-flat-to-multi', () => {
  test('copia qa.environment a qa.environments[default] conservando el plano', async () => {
    const dir = tmp()
    try {
      writeJson(dir, 'harness.config.json', {
        project: {},
        qa: { environment: { container: 'app', api_url: 'http://x' }, default_environment: 'local' },
      })
      expect(await envFlatToMulti.detect(dir)).toBe(true)
      await envFlatToMulti.apply(dir)
      const raw = readJson(dir, 'harness.config.json')
      expect(raw.qa.environments.local.container).toBe('app')
      expect(raw.qa.environment.container).toBe('app') // plano preservado
      expect(await envFlatToMulti.verify(dir)).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('qa-token-env-default', () => {
  test('quita solo el default legacy y conserva un token_env declarado por el proyecto', async () => {
    const dir = tmp()
    try {
      writeJson(dir, 'harness.config.json', {
        project: { name: 'x' },
        qa: {
          environment: { token_env: 'HARNESS_API_TOKEN', container: 'db' },
          environments: {
            local: { token_env: 'HARNESS_API_TOKEN' },
            staging: { token_env: 'PROJECT_TOKEN' },
          },
        },
      })
      expect(await qaTokenEnvDefault.detect(dir)).toBe(true)
      const r = await qaTokenEnvDefault.apply(dir)
      expect(r.applied).toBe(true)
      expect(r.removed).toEqual([
        'qa.environment.token_env',
        'qa.environments.local.token_env',
      ])
      const raw = readJson(dir, 'harness.config.json')
      expect(raw.qa.environment.token_env).toBeUndefined()
      expect(raw.qa.environment.container).toBe('db')
      expect(raw.qa.environments.local.token_env).toBeUndefined()
      expect(raw.qa.environments.staging.token_env).toBe('PROJECT_TOKEN')
      expect(await qaTokenEnvDefault.verify(dir)).toBe(true)
      expect(await qaTokenEnvDefault.detect(dir)).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('aplicación end-to-end del registry', () => {
  test('detectPending → applyPending → marca aplicadas e idempotente', async () => {
    const dir = tmp()
    try {
      writeJson(dir, 'harness.config.json', { project: {}, qa: { test_command: 'npm test' } })
      const pending = await detectPending(dir)
      expect(pending).toContain('config-v1-to-v2')

      const results = await applyPending(dir)
      expect(results.some(r => r.id === 'config-v1-to-v2' && r.verified)).toBe(true)
      expect(await readAppliedMigrations(dir)).toContain('config-v1-to-v2')

      // Idempotente: ya no está pendiente.
      expect(await detectPending(dir)).not.toContain('config-v1-to-v2')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('applyMigration rechaza id desconocido', async () => {
    const dir = tmp()
    try {
      await expect(applyMigration(dir, 'no-existe')).rejects.toThrow(/desconocida/i)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('reuse-new-to-new-code (Ola 6A)', () => {
  test('mueve reuse[].mode=new a new_code[] y es idempotente', async () => {
    const dir = tmp()
    try {
      writeJson(dir, 'progress/T-1/discovery.json', {
        feature: 'T-1',
        reuse: [
          { capability: 'a', mode: 'reference', existing: [{ path: 'src/a.ts', symbol: 'f' }] },
          { capability: 'b', mode: 'new', reason: 'no existe', evidence: { search_terms: ['b'] } },
        ],
      })
      expect(await reuseNewToNewCode.detect(dir)).toBe(true)
      const r = await reuseNewToNewCode.apply(dir)
      expect(r.moved).toBe(1)
      const raw = readJson(dir, 'progress/T-1/discovery.json')
      expect(raw.reuse).toHaveLength(1)
      expect(raw.reuse[0].mode).toBe('reference')
      expect(raw.new_code[0]).toMatchObject({ capability: 'b', why_not_reuse: 'no existe', searched: ['b'] })
      expect(await reuseNewToNewCode.verify(dir)).toBe(true)
      expect(await reuseNewToNewCode.detect(dir)).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('tc-result-contract (Wave 3)', () => {
  test('deriva result/result_kind y checks.kind sin activar strict', async () => {
    const dir = tmp()
    try {
      writeJson(dir, 'progress/T-1/qa_matrix.json', {
        feature: 'T-1',
        automated_tests: [{
          name: 'AT-1', artifact: 'src/a.js', covers: ['R1.1'],
          expected: 'El registro queda persistido',
          mutates: true, cleanup: 'node -e "0"',
          check: 'node -e "0"',
        }],
        manual_tests: [{
          name: 'MT-1', artifact: 'UI', covers: ['R2.1'],
          description: 'El operador ve el estado', expected: 'visible', steps: 'abrir',
        }],
      })
      expect(await tcResultContract.detect(dir)).toBe(true)
      await tcResultContract.apply(dir)
      const raw = readJson(dir, 'progress/T-1/qa_matrix.json')
      expect(raw.automated_tests[0].result).toBe('El registro queda persistido')
      expect(raw.automated_tests[0].result_kind).toBe('state')
      expect(raw.manual_tests[0].result_kind).toBe('manual')
      expect(await tcResultContract.verify(dir)).toBe(true)
      expect(await tcResultContract.detect(dir)).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('doc-contracts-sync (Wave 3)', () => {
  test('agrega contratos faltantes sin pisar existentes', async () => {
    const dir = tmp()
    try {
      mkdirSync(join(dir, 'docs'), { recursive: true })
      writeFileSync(join(dir, 'docs', 'runbook.md'), '# Runbook\n', 'utf8')
      writeFileSync(join(dir, 'docs', 'custom.md'), '# Custom\n', 'utf8')
      writeJson(dir, 'harness.config.json', {
        project: {
          name: 'demo',
          doc_contracts: { 'docs/runbook.md': { purpose: 'Existente' } },
        },
      })
      expect(await docContractsSync.detect(dir)).toBe(true)
      await docContractsSync.apply(dir)
      const raw = readJson(dir, 'harness.config.json')
      expect(raw.project.doc_contracts['docs/runbook.md'].purpose).toBe('Existente')
      expect(raw.project.doc_contracts['docs/custom.md']).toMatchObject({
        maintainer: 'leader',
        readers: ['leader'],
      })
      expect(await docContractsSync.verify(dir)).toBe(true)
      expect(await docContractsSync.detect(dir)).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('qa-phase-reorder (Fase 7, D7 backcompat)', () => {
  test('normaliza gates.review aprobado sin reabrir cerrados ni tocar tests_run legacy', async () => {
    const dir = tmp()
    try {
      writeJson(dir, 'progress/T-1/state.json', {
        ticket: 'T-1', status: 'done',
        gates: {
          docs: { status: 'approved', matrix_hash: 'h1' },
          qa: { status: 'approved', matrix_hash: 'h1' },
          tests: { status: 'approved', approved_at: '2026-01-01T00:00:00.000Z' },
          review: { status: 'approved', failed_at: '2026-01-01T00:00:00.000Z', errors: ['viejo'] },
        },
      })
      writeJson(dir, 'progress/T-1/impl.json', {
        feature: 'T-1', files_modified: ['src/a.js'],
        tests_run: [{ name: 'AT-1', status: 'passed', jira_test_case_id: 'TC-1' }],
      })
      expect(await qaPhaseReorder.detect(dir)).toBe(true)
      const plan = await qaPhaseReorder.plan(dir)
      expect(plan.files).toEqual(['progress/T-1/state.json'])
      const applied = await qaPhaseReorder.apply(dir)
      expect(applied.applied).toBe(true)
      expect(applied.migrated).toBe(1)
      const state = readJson(dir, 'progress/T-1/state.json')
      expect(state.status).toBe('done')
      expect(state.gates.review.approved_at).toBe('2026-01-01T00:00:00.000Z')
      expect(state.gates.review.failed_at).toBeUndefined()
      expect(state.gates.review.errors).toBeUndefined()
      expect(readJson(dir, 'progress/T-1/impl.json').tests_run).toHaveLength(1)
      expect(await qaPhaseReorder.verify(dir)).toBe(true)
      expect(await qaPhaseReorder.detect(dir)).toBe(false)
      expect((await qaPhaseReorder.apply(dir)).applied).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('no toca un ticket legacy con matrix_hash no nulo y gates.qa ausente', async () => {
    const dir = tmp()
    try {
      writeJson(dir, 'progress/T-1/state.json', {
        ticket: 'T-1',
        gates: {
          docs: { status: 'approved', matrix_hash: 'h1' },
          review: { status: 'approved' },
        },
      })
      expect(await qaPhaseReorder.detect(dir)).toBe(false)
      expect((await qaPhaseReorder.apply(dir)).applied).toBe(false)
      expect(await qaPhaseReorder.verify(dir)).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
