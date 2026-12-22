import { buildResumeHandoff } from '../../src/commands/resume.js'

describe('resume handoff', () => {
  test('reconstruye current.md para el ticket retomado, no para el pausado anterior', () => {
    const feature = { jira_id: 'PROJ-A', name: 'Ticket A' }
    const state = {
      status: 'paused',
      gates: {
        docs: { status: 'approved' },
        qa: { status: 'approved' },
        tests: { status: 'pending' },
        review: { status: 'pending' },
        merge: { phase: 'pending' },
      },
    }
    const text = buildResumeHandoff(feature, state)
    expect(text).toContain('# Current Task: Resume Ticket A')
    expect(text).toContain('**Ticket:** PROJ-A')
    expect(text).toContain('**Status:** in_progress')
    expect(text).toContain('progress/PROJ-A/state.json')
    expect(text).not.toContain('PROJ-B')
  })

  test('funciona sin state.json', () => {
    const text = buildResumeHandoff({ jira_id: 'PROJ-A', name: 'Ticket A' }, null)
    expect(text).toContain('**Fase:** resume')
    expect(text).toContain('progress/PROJ-A/state.json')
  })
})
