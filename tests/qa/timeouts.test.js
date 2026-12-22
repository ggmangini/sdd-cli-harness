import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  measureTimeout,
  MIN_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  appendTimeoutSample,
  measureTimeoutForCommand,
} from '../../src/qa/timeouts.js'

describe('measureTimeout (M2.3 / M19.2)', () => {
  test('sin historial + runnerDefault → usa default (clamp)', () => {
    const r = measureTimeout({ entries: [], runnerDefault: 10 * 60 * 1000 })
    expect(r).toMatchObject({ source: 'runner-default', sample: 0 })
    expect(r.timeout_ms).toBe(10 * 60 * 1000)
  })

  test('sin historial sin default → null (no inventa)', () => {
    expect(measureTimeout({ entries: [] })).toEqual({ timeout_ms: null, source: 'no-history', sample: 0 })
  })

  test('con <5 muestras usa max×2 (clamp mínimo)', () => {
    const entries = [
      { kind: 'suite', status: 'passed', duration_ms: 1000 },
      { kind: 'suite', status: 'failed', duration_ms: 2000 },
    ]
    const r = measureTimeout({ entries })
    expect(r.source).toBe('measured-max')
    expect(r.timeout_ms).toBe(MIN_TIMEOUT_MS)
  })

  test('con ≥5 muestras usa p95×2 (clamp máximo)', () => {
    const entries = Array.from({ length: 20 }, (_, i) => ({ kind: 'suite', status: 'passed', duration_ms: (i + 1) * 60 * 1000 }))
    const r = measureTimeout({ entries })
    expect(r.source).toBe('measured-p95')
    expect(r.timeout_ms).toBe(MAX_TIMEOUT_MS)
  })

  test('excluye timeout/environment_blocked y no-suite', () => {
    const entries = [
      { kind: 'suite', status: 'passed', duration_ms: 1000 },
      { kind: 'suite', status: 'timeout', duration_ms: 999999 },
      { kind: 'suite', status: 'environment_blocked', duration_ms: 999999 },
      { kind: 'quality', status: 'passed', duration_ms: 999999 },
    ]
    expect(measureTimeout({ entries }).sample).toBe(1)
  })
})

describe('persistencia global por comando (.harness/timeouts.json)', () => {
  test('append + measure', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-timeouts-'))
    try {
      for (let i = 0; i < 5; i++) {
        await appendTimeoutSample(dir, { command: 'npm test', duration_ms: (i + 1) * 1000, status: 'passed' })
      }
      const r = await measureTimeoutForCommand(dir, 'npm test')
      expect(r.sample).toBe(5)
      expect(r.source).toBe('measured-p95')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('ignora estados no certificables', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-timeouts-'))
    try {
      await appendTimeoutSample(dir, { command: 'npm test', duration_ms: 1000, status: 'timeout' })
      await appendTimeoutSample(dir, { command: 'npm test', duration_ms: 1000, status: 'environment_blocked' })
      const r = await measureTimeoutForCommand(dir, 'npm test')
      expect(r.sample).toBe(0)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
