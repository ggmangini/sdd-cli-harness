import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  normalizeExecution,
  appendExecution,
  readExecutions,
  latestExecutions,
  executionReusable,
  isReuseEligible,
  hasHashableInputs,
  newGateRunId,
} from '../../src/qa/executionLedger.js'

describe('executionLedger: kind suite (M19.2)', () => {
  test('normalizeExecution acepta kind: suite', () => {
    const e = normalizeExecution({
      kind: 'suite',
      status: 'passed',
      duration_ms: 42000,
      test_count: 54,
      suite_run_id: 'sha256:abc',
      command: 'npm test',
    })
    expect(e.kind).toBe('suite')
    expect(e.test_count).toBe(54)
    expect(e.suite_run_id).toBe('sha256:abc')
    expect(e.duration_ms).toBe(42000)
  })

  test('latestExecutions ignora suite (no se reutiliza como test)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-ledger-'))
    try {
      await appendExecution('T-1', { kind: 'suite', status: 'passed', duration_ms: 1000, command: 'npm test' }, dir)
      await appendExecution('T-1', { kind: 'acceptance', test: 'AT-1', status: 'passed', certifiable: true }, dir)
      const latest = await latestExecutions('T-1', dir)
      expect(latest.has('AT-1')).toBe(true)
      // La entrada suite no tiene `test`; no aparece en el mapa de reuso.
      expect([...latest.values()].every(e => e.test)).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('gate_run_id distingue corridas y se comparte dentro de una', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-ledger-'))
    try {
      expect(normalizeExecution({ gate_run_id: 'g-1' }).gate_run_id).toBe('g-1')
      expect(newGateRunId('tests')).not.toBe(newGateRunId('tests'))
      await appendExecution('T-1', { kind: 'acceptance', test: 'A', status: 'passed' }, dir)
      await appendExecution('T-1', { kind: 'acceptance', test: 'B', status: 'passed', gate_run_id: 'shared' }, dir)
      await appendExecution('T-1', { kind: 'acceptance', test: 'C', status: 'passed', gate_run_id: 'shared' }, dir)
      const entries = await readExecutions('T-1', dir)
      const byTest = new Map(entries.map(entry => [entry.test, entry]))
      expect(byTest.get('A').gate_run_id).toBeTruthy()
      expect(byTest.get('B').gate_run_id).toBe('shared')
      expect(byTest.get('C').gate_run_id).toBe('shared')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('code_hash participa en la decisi?n de reuso', () => {
    const entry = normalizeExecution({
      status: 'passed', certifiable: true, phase: 'gate',
      input_hash: 'in', code_hash: 'code',
    })
    expect(executionReusable(entry, { inputHash: 'in', codeHash: 'code' })).toBe(true)
    expect(executionReusable(entry, { inputHash: 'in', codeHash: 'other' })).toBe(false)
  })

  test('static puede reusar por code_hash; live/mutates exigen inputs hashables', () => {
    expect(isReuseEligible({ type: 'static' }, { codeHash: 'code' })).toBe(true)
    expect(isReuseEligible({ type: 'static' }, { codeHash: null })).toBe(false)
    expect(isReuseEligible({ type: 'live-api' }, { codeHash: 'code' })).toBe(false)
    expect(isReuseEligible({ type: 'live-api', inputs: { files: ['a'] } }, { codeHash: 'code' })).toBe(true)
    expect(isReuseEligible({ type: 'static', mutates: true }, { codeHash: 'code' })).toBe(false)
    expect(hasHashableInputs({ inputs: { env: ['TOKEN'] } })).toBe(true)
    expect(hasHashableInputs({ inputs: { services: ['db'] } })).toBe(false)
  })

  test('isReuseEligible live con inputs derivados + environment_hash (CLI-05)', () => {
    expect(isReuseEligible({ type: 'live-api' }, { codeHash: 'c', derivedInputs: true, environmentHash: 'env' })).toBe(true)
    expect(isReuseEligible({ type: 'live-api' }, { codeHash: 'c', derivedInputs: true, environmentHash: null })).toBe(false)
    expect(isReuseEligible({ type: 'static', mutates: true }, { codeHash: 'c', derivedInputs: true, environmentHash: 'env' })).toBe(true)
  })

  test('environment_hash participa en el reuso', () => {
    const entry = normalizeExecution({
      status: 'passed', certifiable: true, phase: 'gate',
      input_hash: 'in', code_hash: 'code', environment_hash: 'env-1',
    })
    expect(executionReusable(entry, { inputHash: 'in', codeHash: 'code', environmentHash: 'env-1' })).toBe(true)
    expect(executionReusable(entry, { inputHash: 'in', codeHash: 'code', environmentHash: 'env-2' })).toBe(false)
    expect(executionReusable(entry, { inputHash: 'in', codeHash: 'code', requireEnvironmentHash: true })).toBe(true)
    expect(executionReusable(normalizeExecution({
      status: 'passed', certifiable: true, phase: 'gate',
      input_hash: 'in', code_hash: 'code',
    }), { inputHash: 'in', codeHash: 'code', requireEnvironmentHash: true })).toBe(false)
  })
})
