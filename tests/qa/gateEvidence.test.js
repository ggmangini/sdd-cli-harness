import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { gateEvidenceIssues, formatGateRuns } from '../../src/qa/gateEvidence.js'

describe('evidencia de gates', () => {
  test('un gate passed con run_id, exit_code=0 y evidencia es válido', () => {
    expect(gateEvidenceIssues([{
      name: 'build',
      command: 'npm run build',
      status: 'passed',
      exit_code: 0,
      run_id: 'run-1',
      evidence: ['dist/index.js'],
    }])).toEqual([])
  })

  test('passed sin exit_code=0 falla', () => {
    const missing = gateEvidenceIssues([{
      name: 'build', command: 'npm run build', status: 'passed',
      run_id: 'run-1', evidence: 'ok',
    }])
    expect(missing.join(' ')).toContain('passed exige exit_code=0')
    const nonZero = gateEvidenceIssues([{
      name: 'build', command: 'npm run build', status: 'passed',
      exit_code: 1, run_id: 'run-1', evidence: 'ok',
    }])
    expect(nonZero.join(' ')).toContain('passed exige exit_code=0')
  })

  test('sin run_id no es evidencia', () => {
    const issues = gateEvidenceIssues([{
      name: 'build',
      command: 'npm run build',
      status: 'passed',
      exit_code: 0,
      evidence: 'ok',
    }])
    expect(issues.join(' ')).toContain('sin run_id')
  })

  test('passed sin evidence no certifica', () => {
    const issues = gateEvidenceIssues([{
      name: 'typecheck',
      command: 'npm run typecheck',
      status: 'passed',
      exit_code: 0,
      run_id: 'run-2',
    }])
    expect(issues.join(' ')).toContain('passed sin evidence')
  })

  test('failed/blocked/not_run bloquean; skipped exige motivo', () => {
    const issues = gateEvidenceIssues([
      { name: 'build', command: 'build', status: 'failed', run_id: 'r1', reason: 'TS error' },
      { name: 'apply', command: 'apply', status: 'blocked', run_id: 'r2' },
      { name: 'migrate', command: 'migrate', status: 'not_run', run_id: 'r3' },
      { name: 'upgrade', command: 'upgrade', status: 'skipped', run_id: 'r4' },
    ])
    expect(issues.some(issue => issue.includes('failed no es verde'))).toBe(true)
    expect(issues.some(issue => issue.includes('blocked no es verde'))).toBe(true)
    expect(issues.some(issue => issue.includes('not_run no es verde'))).toBe(true)
    expect(issues.some(issue => issue.includes('skipped sin reason/evidence'))).toBe(true)
  })

  test('con cwd, una evidence de archivo debe existir, no estar vacía y ser legible o tener summary', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gate-evidence-'))
    try {
      mkdirSync(join(dir, 'progress', 'P-1', 'gates'), { recursive: true })
      const base = {
        name: 'build', command: 'npm run build', status: 'passed', exit_code: 0, run_id: 'r1',
      }
      writeFileSync(join(dir, 'progress', 'P-1', 'gates', 'build.log'), 'ok\n')
      const good = gateEvidenceIssues([{
        ...base, evidence: 'progress/P-1/gates/build.log',
      }], { cwd: dir })
      expect(good).toEqual([])

      const bad = gateEvidenceIssues([{
        ...base, evidence: 'progress/P-1/gates/missing.log',
      }], { cwd: dir })
      expect(bad.join(' ')).toContain('evidence no existe')

      writeFileSync(join(dir, 'progress', 'P-1', 'gates', 'empty.log'), '')
      const empty = gateEvidenceIssues([{
        ...base, evidence: 'progress/P-1/gates/empty.log',
      }], { cwd: dir })
      expect(empty.join(' ')).toContain('evidence vacío')

      // Log binario/no textual: falla si no hay summary; pasa con summary.
      writeFileSync(join(dir, 'progress', 'P-1', 'gates', 'binary.log'), Buffer.from([0, 1, 2, 3, 0, 255]))
      const binary = gateEvidenceIssues([{
        ...base, evidence: 'progress/P-1/gates/binary.log',
      }], { cwd: dir })
      expect(binary.join(' ')).toContain('binario/no textual sin "summary"')
      const summarized = gateEvidenceIssues([{
        ...base, evidence: 'progress/P-1/gates/binary.log',
        summary: 'typecheck OK (exit 0)',
      }], { cwd: dir })
      expect(summarized).toEqual([])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('formatGateRuns resume sin ocultar run_id/evidencia', () => {
    const lines = formatGateRuns([{
      name: 'build', command: 'npm run build', status: 'passed',
      exit_code: 0, run_id: 'run-9', duration_ms: 1200, evidence: ['dist/app.js'],
    }])
    expect(lines[0]).toContain('build: passed')
    expect(lines[0]).toContain('run run-9')
    expect(lines[0]).toContain('1200 ms')
    expect(lines[0]).toContain('evidence: dist/app.js')
  })
})
