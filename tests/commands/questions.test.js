import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ensureTicketState, readTicketState } from '../../src/state/ticketState.js'
import { questionsAction } from '../../src/commands/questions.js'

function makeDir() {
  const dir = mkdtempSync(join(tmpdir(), 'harness-questions-cmd-'))
  writeFileSync(join(dir, 'feature_list.json'), JSON.stringify([{
    id: 'id-1',
    name: 'Ticket',
    status: 'in_progress',
    jira_id: 'P-1',
    jira_status: 'In Progress',
    ticket_type: 'Story',
  }]), 'utf8')
  return dir
}

describe('harness questions (leader)', () => {
  test('ask → list → answer → consume por código', async () => {
    const dir = makeDir()
    try {
      await ensureTicketState('P-1', { cwd: dir })

      const asked = await questionsAction('ask', null, {
        ticket: 'P-1', question: '¿Aplica la decisión?', owner: 'human', source: 'leader',
      }, dir)
      expect(asked.created).toBe(true)
      expect(asked.question.status).toBe('open')

      const listed = await questionsAction('list', null, { ticket: 'P-1' }, dir)
      expect(listed.counts).toMatchObject({ open: 1, answered: 0, consumed: 0 })

      const answered = await questionsAction('answer', asked.question.id, {
        ticket: 'P-1', answer: 'Sí', by: 'human',
      }, dir)
      expect(answered.question.status).toBe('answered')

      const afterAnswer = await questionsAction('list', null, { ticket: 'P-1' }, dir)
      expect(afterAnswer.counts).toMatchObject({ open: 0, answered: 1, consumed: 0 })

      const pending = await questionsAction('ask', null, {
        ticket: 'P-1', question: '¿Pendiente?', owner: 'human', source: 'leader',
      }, dir)
      const notAnswered = await questionsAction('consume', pending.question.id, {
        ticket: 'P-1', by: 'leader',
      }, dir)
      expect(notAnswered.changed).toBe(false)
      expect(notAnswered.question.status).toBe('open')

      const consumed = await questionsAction('consume', null, {
        ticket: 'P-1', allAnswered: true, by: 'leader',
      }, dir)
      expect(consumed.changed).toBe(true)
      expect(consumed.questions).toHaveLength(1)

      const state = await readTicketState('P-1', dir)
      expect(state.questions[0]).toMatchObject({ status: 'consumed', consumed_by: 'leader' })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
