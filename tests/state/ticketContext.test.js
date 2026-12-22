import { evaluateTicketContext, formatTicketBranchSummary } from '../../src/state/ticketContext.js'

function ctx(overrides = {}) {
  return {
    command: 'test',
    feature: { jira_id: 'A', status: 'in_progress' },
    ticketId: 'A',
    currentBranch: 'A',
    expectedBranch: 'A',
    branchMatches: true,
    branchExists: true,
    otherInProgress: null,
    gitState: {
      mergeInProgress: false,
      rebaseInProgress: false,
      cherryPickInProgress: false,
      revertInProgress: false,
      unmerged: [],
    },
    ...overrides,
  }
}

describe('ticketContext — guardia de branch', () => {
  test('branch correcta: no hay checkout ni warning', () => {
    expect(evaluateTicketContext(ctx(), { mode: 'auto' })).toMatchObject({
      ok: true, needsCheckout: false, warning: null,
    })
  })

  test('branch distinta en auto: alinea si es seguro', () => {
    const res = evaluateTicketContext(ctx({
      currentBranch: 'B', branchMatches: false,
    }), { mode: 'auto' })
    expect(res.ok).toBe(true)
    expect(res.needsCheckout).toBe(true)
    expect(res.warning).toContain('Estás en la branch B')
  })

  test('branch distinta en require: falla antes de ejecutar', () => {
    const res = evaluateTicketContext(ctx({
      currentBranch: 'B', branchMatches: false,
    }), { mode: 'require' })
    expect(res.ok).toBe(false)
    expect(res.message).toContain('apunta a A')
    expect(res.hint).toContain('resume A')
  })

  test('branch distinta en read: solo avisa', () => {
    const res = evaluateTicketContext(ctx({
      currentBranch: 'B', branchMatches: false,
    }), { mode: 'read' })
    expect(res.ok).toBe(true)
    expect(res.warning).toContain('Estás en la branch B')
  })

  test('A-18: cierre post-merge no bloquea por branch base', () => {
    const res = evaluateTicketContext(ctx({
      currentBranch: 'main', branchMatches: false, isClosing: true,
    }), { mode: 'auto' })
    expect(res.ok).toBe(true)
    expect(res.needsCheckout).toBe(false)
    expect(res.closing).toBe(true)
    expect(res.warning).toBeNull()
  })

  test('otro ticket in_progress bloquea el cambio', () => {
    const res = evaluateTicketContext(ctx({
      currentBranch: 'B', branchMatches: false,
      otherInProgress: { jira_id: 'C', status: 'in_progress' },
    }), { mode: 'auto' })
    expect(res.ok).toBe(false)
    expect(res.message).toContain('C está in_progress')
    expect(res.hint).toContain('harness pause C')
  })

  test('merge/rebase en curso bloquea', () => {
    const res = evaluateTicketContext(ctx({
      currentBranch: 'B', branchMatches: false,
      gitState: { mergeInProgress: true, unmerged: [] },
    }), { mode: 'auto' })
    expect(res.ok).toBe(false)
    expect(res.message).toContain('merge en curso')
  })

  test('branch destino inexistente bloquea', () => {
    const res = evaluateTicketContext(ctx({
      currentBranch: 'B', branchMatches: false, branchExists: false,
    }), { mode: 'auto' })
    expect(res.ok).toBe(false)
    expect(res.message).toContain('no existe en local')
  })

  test('formatTicketBranchSummary admite etiqueta y branch por crear', () => {
    const text = formatTicketBranchSummary(ctx({
      currentBranch: 'main', branchMatches: false, branchExists: false,
    }), { ticketLabel: 'Ticket a iniciar', allowMissingBranch: true })
    expect(text).toContain('Ticket a iniciar: A')
    expect(text).toContain('(se creará)')
  })

  test('formatTicketBranchSummary muestra branch actual y esperada', () => {
    const text = formatTicketBranchSummary(ctx({
      currentBranch: 'B', branchMatches: false,
    }))
    expect(text).toContain('Branch actual:              B')
    expect(text).toContain('Ticket activo (harness): A')
    expect(text).toContain('Branch esperada para A: A')
    expect(text).toContain('Estado inconsistente')
  })
})
