import {
  closurePlan,
  closureMessage,
  closurePendingLabels,
  applyRemoteMerge,
} from '../../src/state/closure.js'

describe('closure state machine', () => {
  test('avanza merge → tag → jira_done → bookkeeping → done', () => {
    expect(closurePlan({}).next).toBe('merge')
    expect(closurePlan({ merged: true }).next).toBe('tag')
    expect(closurePlan({ merged: true, tag: 'v1.0.1' }).next).toBe('jira_done')
    expect(closurePlan({ merged: true, tag: 'v1.0.1', jira_done: true }).next).toBe('bookkeeping')
    expect(closurePlan({ merged: true, tag: 'v1.0.1', jira_done: true, bookkeeping: true }).next).toBe('done')
    expect(closurePlan({ merged: true, tag: 'v1.0.1', jira_done: true, bookkeeping: true, done: true }).complete).toBe(true)
  })

  test('A-29: phase done con tag:null no es cierre completo (resume debe crear el tag)', () => {
    const s = {
      phase: 'done', merged: true, pr: 22, tag: null, jira_done: true,
      bookkeeping: true, done: true, closure_pending: true,
    }
    const plan = closurePlan(s)
    expect(plan.complete).toBe(false)
    expect(plan.pending).toEqual(['tag'])
    expect(closureMessage(s, { featureId: 'P-1' })).toContain('tag de versión')
  })

  test('release_skipped resuelve el paso de tag sin tag', () => {
    const plan = closurePlan({
      merged: true, tag: null, release_skipped: true,
      jira_done: true, bookkeeping: true, done: true,
    })
    expect(plan.tagged).toBe(true)
    expect(plan.pending).toEqual([])
    expect(plan.complete).toBe(true)
    expect(closureMessage(
      { merged: true, tag: null, release_skipped: true, jira_done: true, bookkeeping: true, done: true },
      { featureId: 'P-1' }
    )).toContain('ya está cerrado')
  })

  test('tolera phase sin flags (estado legado/parcial)', () => {
    expect(closurePlan({ phase: 'merged' }).tagged).toBe(false)
    expect(closurePlan({ phase: 'tagged' }).tagged).toBe(true)
    expect(closurePlan({ phase: 'jira_done' }).jiraDone).toBe(true)
    expect(closurePlan({ phase: 'bookkeeping' }).bookkeeping).toBe(true)
    expect(closurePlan({ phase: 'done' }).done).toBe(true)
  })

  test('closurePendingLabels describe exactamente lo que falta', () => {
    expect(closurePendingLabels({ merged: true })).toEqual([
      'tag de versión',
      'transición Done en Jira',
      'commit de bookkeeping',
      'marcar el ticket como done',
    ])
  })

  test('closureMessage no manda a re-correr sin decir qué falta', () => {
    const notMerged = closureMessage({}, { featureId: 'P-1' })
    expect(notMerged).toContain('Falta el merge')
    expect(notMerged).toContain('harness approve merge P-1')

    const merged = closureMessage({ merged: true, pr: 20 }, { featureId: 'P-1' })
    expect(merged).toContain('PR #20')
    expect(merged).toContain('tag de versión')
    expect(merged).toContain('--resume-closure')

    const done = closureMessage(
      { merged: true, tag: 'v1', jira_done: true, bookkeeping: true, done: true },
      { featureId: 'P-1' })
    expect(done).toContain('ya está cerrado')
    expect(done).not.toContain('Re-corre')
  })

  test('A-29: done:true sin tag no es cierre completo (resume debe crear el tag)', () => {
    const partial = { merged: true, tag: null, jira_done: true, bookkeeping: true, done: true, closure_pending: true }
    const plan = closurePlan(partial)
    expect(plan.complete).toBe(false)
    expect(plan.pending).toEqual(['tag'])
    expect(closureMessage(partial, { featureId: 'P-1' })).toContain('tag de versión')
  })

  test('applyRemoteMerge no retrocede un cierre ya done', () => {
    const done = { merged: true, tag: 'v1', jira_done: true, bookkeeping: true, done: true, phase: 'done' }
    const applied = applyRemoteMerge(done, { merged: true, pr: 20 })
    expect(applied.done).toBe(true)
    expect(applied.phase).toBe('done')
    expect(applied.reconciled).toBe(true)
  })

  test('applyRemoteMerge reconstruye merged desde remoto', () => {
    const applied = applyRemoteMerge({}, { merged: true, pr: 33 }, { source: 'github' })
    expect(applied.merged).toBe(true)
    expect(applied.pr).toBe(33)
    expect(applied.phase).toBe('merged')
    expect(applied.source).toBe('github')
  })
})
