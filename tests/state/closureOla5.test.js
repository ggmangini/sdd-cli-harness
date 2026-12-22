import { closurePlan, verifyClosureEvidence, CLOSURE_PHASES } from '../../src/state/closure.js'

const REQUIRE = { require_remote: true, require_tag: true, require_jira_done: true }

describe('closurePlan con evidencia (M24.3)', () => {
  test('incluye la fase reopened', () => {
    expect(CLOSURE_PHASES).toContain('reopened')
  })

  test('done sin requirements → completo (compat)', () => {
    const plan = closurePlan({ done: true, merged: true, tag: 'v1', jira_done: true, bookkeeping: true })
    expect(plan.done).toBe(true)
    expect(plan.complete).toBe(true)
  })

  test('done pero sin evidencia → se reabre', () => {
    const plan = closurePlan(
      { done: true, merged: true, tag: 'v1', jira_done: true, bookkeeping: true, facts: {}, evidence: [] },
      REQUIRE,
    )
    expect(plan.reopened).toBe(true)
    expect(plan.done).toBe(false)
    expect(plan.complete).toBe(false)
  })

  test('done con evidencia completa → completo', () => {
    const plan = closurePlan(
      { done: true, merged: true, tag: 'v1', jira_done: true, bookkeeping: true, facts: { merge_commit: 'm', tag_sha: 't', jira_status: 'Done' }, evidence: [{ step: 'bookkeeping' }] },
      REQUIRE,
    )
    expect(plan.reopened).toBe(false)
    expect(plan.complete).toBe(true)
  })

  test('phase reopened → done false', () => {
    const plan = closurePlan({ phase: 'reopened', merged: true, tag: 'v1', jira_done: true, bookkeeping: true })
    expect(plan.done).toBe(false)
    expect(plan.reopened).toBe(true)
  })
})

describe('verifyClosureEvidence', () => {
  test('reporta pasos faltantes', () => {
    expect(verifyClosureEvidence({ facts: { merge_commit: 'm' } }, REQUIRE).missing).toEqual(expect.arrayContaining(['tag', 'jira_done']))
    expect(verifyClosureEvidence({ facts: { merge_commit: 'm', tag_sha: 't', jira_status: 'Done' } }, REQUIRE).ok).toBe(true)
  })

  test('bookkeeping requiere evidencia', () => {
    const r = verifyClosureEvidence({ facts: { merge_commit: 'm', tag_sha: 't', jira_status: 'Done' }, bookkeeping: true }, REQUIRE)
    expect(r.missing).toContain('bookkeeping')
  })
})
