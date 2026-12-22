import { rollbackRestoreDecision } from '../../src/deploy/index.js'

describe('rollback y restore de datos', () => {
  test('target sin requisito no bloquea', () => {
    expect(rollbackRestoreDecision({ name: 'prod' }, {}))
      .toEqual({ ok: true, mode: 'not-required' })
  })

  test('target que requiere datos bloquea sin confirmación', () => {
    const res = rollbackRestoreDecision({ name: 'prod', requires_data_restore: true }, {})
    expect(res.ok).toBe(false)
    expect(res.error).toContain('--restore-confirmed')
  })

  test('confirmación explícita o backup desbloquean', () => {
    expect(rollbackRestoreDecision(
      { name: 'prod', requires_data_restore: true },
      { restoreConfirmed: true }
    )).toMatchObject({ ok: true, mode: 'confirmed' })
    expect(rollbackRestoreDecision(
      { name: 'prod', requires_data_restore: true },
      { backup: 'bkp-2026-11-15' }
    )).toMatchObject({ ok: true, mode: 'backup', backup: 'bkp-2026-11-15' })
  })
})
