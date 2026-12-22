import {
  summarizeExecutionStatuses,
  summarizeDeclaredTests,
  formatStatusSummary,
} from '../../src/qa/executionSummary.js'

describe('resumen de ejecuciones para merge', () => {
  test('cuenta solo estados conocidos y conserva el total', () => {
    const summary = summarizeExecutionStatuses([
      { status: 'passed' },
      { status: 'passed' },
      { status: 'failed' },
      { status: 'not_run' },
      { status: 'inventado' },
    ])
    expect(summary.total).toBe(4)
    expect(summary.counts.passed).toBe(2)
    expect(summary.counts.failed).toBe(1)
    expect(summary.counts.not_run).toBe(1)
  })

  test('ledger verde y tests_run viejo se reportan por separado', () => {
    const ledger = Array.from({ length: 13 }, () => ({ status: 'passed' }))
    const machine = summarizeExecutionStatuses(ledger)
    const declared = summarizeDeclaredTests([
      ...Array.from({ length: 7 }, () => ({ status: 'passed' })),
      ...Array.from({ length: 6 }, () => ({ status: 'failed' })),
    ])
    expect(machine.total).toBe(13)
    expect(formatStatusSummary(machine)).toBe('13: 13 passed')
    expect(declared.total).toBe(13)
    expect(formatStatusSummary(declared)).toBe('13: 7 passed · 6 failed')
    expect(formatStatusSummary({ total: 0, counts: {} })).toBe('0 ejecuciones')
  })
})
