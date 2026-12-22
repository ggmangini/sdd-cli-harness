import { evaluateMergeFacts, verifyMergeFacts, buildClosureFacts } from '../../src/state/mergeFacts.js'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

describe('evaluateMergeFacts (M24.2)', () => {
  test('pr MERGED + ancestro → merged', () => {
    expect(evaluateMergeFacts({ mode: 'pr', pr: { state: 'MERGED' }, isAncestor: true })).toMatchObject({ merged: true, degraded: false })
  })

  test('pr CLOSED sin merge → no merged', () => {
    const r = evaluateMergeFacts({ mode: 'pr', pr: { state: 'CLOSED', merged: false }, isAncestor: false })
    expect(r.merged).toBe(false)
    expect(r.reason).toMatch(/cerrado sin merge/)
  })

  test('pr MERGED pero no ancestro → no merged', () => {
    expect(evaluateMergeFacts({ mode: 'pr', pr: { state: 'MERGED' }, isAncestor: false }).merged).toBe(false)
  })

  test('pr sin API y sin ancestro → degraded', () => {
    expect(evaluateMergeFacts({ mode: 'pr', pr: { state: 'OPEN' }, isAncestor: null })).toMatchObject({ merged: false, degraded: true })
  })

  test('local exige ancestro', () => {
    expect(evaluateMergeFacts({ mode: 'local', isAncestor: true }).merged).toBe(true)
    expect(evaluateMergeFacts({ mode: 'local', isAncestor: false }).merged).toBe(false)
  })

  test('offline con ancestro → merged + degraded', () => {
    expect(evaluateMergeFacts({ mode: 'offline', isAncestor: true })).toMatchObject({ merged: true, degraded: true })
  })
})

describe('verifyMergeFacts con deps inyectadas', () => {
  test('no confía en el estado: usa PR + ancestro inyectados', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-mfacts-'))
    try {
      const r = await verifyMergeFacts({
        cwd: dir,
        ticket: 'T-1',
        mode: 'pr',
        deps: { mergeCommit: 'abc', baseSha: 'base', isAncestor: true, pr: { state: 'MERGED' } },
      })
      expect(r).toMatchObject({ merged: true, merge_commit: 'abc', base_sha: 'base' })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('buildClosureFacts', () => {
  test('arma facts con merge/tag/jira', () => {
    const facts = buildClosureFacts({ merge: { merge_commit: 'm', base_sha: 'b', pr: 7 }, tagSha: 't', jiraStatus: 'Done' })
    expect(facts).toMatchObject({ merge_commit: 'm', base_sha: 'b', pr: 7, tag_sha: 't', jira_status: 'Done' })
  })
})
