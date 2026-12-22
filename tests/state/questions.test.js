import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ensureTicketState, readTicketState } from '../../src/state/ticketState.js'
import {
  askQuestion,
  answerQuestion,
  consumeQuestion,
  consumeAnsweredQuestions,
  collectQuestions,
  questionFingerprint,
  questionIdentity,
} from '../../src/state/questions.js'

function tmp() {
  return mkdtempSync(join(tmpdir(), 'harness-questions-'))
}

describe('preguntas sin archivo nuevo', () => {
  test('ask es idempotente, answer/consume transicionan y no crean archivos extra', async () => {
    const dir = tmp()
    try {
      await ensureTicketState('P-1', { cwd: dir })
      const first = await askQuestion('P-1', {
        question: '¿El campo elimina el email?',
        owner: 'human',
        impact: 'blocks_progress',
        source: 'platform',
      }, dir)
      expect(first.created).toBe(true)
      const second = await askQuestion('P-1', {
        question: '  ¿El campo elimina el email?  ',
        owner: 'human',
        impact: 'blocks_progress',
        source: 'platform',
      }, dir)
      expect(second.created).toBe(false)
      expect(second.question.id).toBe(first.question.id)

      const answered = await answerQuestion('P-1', first.question.id, 'Sí, lo elimina', { by: 'human' }, dir)
      expect(answered.question.status).toBe('answered')
      const consumed = await consumeQuestion('P-1', first.question.id, { by: 'leader' }, dir)
      expect(consumed.question.status).toBe('consumed')

      const reopened = await askQuestion('P-1', {
        question: '¿El campo elimina el email?',
        owner: 'human',
        source: 'platform',
      }, dir)
      expect(reopened.created).toBe(true)
      expect(reopened.question.id).not.toBe(first.question.id)

      const state = await readTicketState('P-1', dir)
      expect(state.questions).toHaveLength(2)
      expect(state.questions.find(item => item.id === first.question.id).status).toBe('consumed')
      expect(state.questions.find(item => item.id === reopened.question.id).status).toBe('open')
      const files = []
      const fs = await import('fs')
      const walk = (base) => {
        for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
          const full = join(base, entry.name)
          if (entry.isDirectory()) walk(full)
          else files.push(full)
        }
      }
      walk(join(dir, 'progress', 'P-1'))
      expect(files.some(file => file.endsWith('questions.json'))).toBe(false)
      expect(readFileSync(join(dir, 'progress', 'history.md'), 'utf8')).toContain('[A]')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('ask deduplica contra open_questions aunque cambie el artefacto', async () => {
    const dir = tmp()
    try {
      await ensureTicketState('P-3', { cwd: dir })
      mkdirSync(join(dir, 'progress', 'P-3'), { recursive: true })
      writeFileSync(join(dir, 'progress', 'P-3', 'discovery.json'), JSON.stringify({
        open_questions: [{ description: '¿Aplica la decisión?', impact: 'blocks_progress', owner: 'human' }],
      }), 'utf8')

      const first = await askQuestion('P-3', {
        question: '¿Aplica la decisión?',
        owner: 'human',
      }, dir)
      expect(first.created).toBe(true)
      expect(first.question.artifact).toBe('progress/P-3/discovery.json')
      expect(first.question.source).toBe('discovery')

      const second = await askQuestion('P-3', {
        question: '  ¿Aplica la decisión?  ',
        owner: 'human',
        artifact: 'progress/P-3/qa_matrix.json',
        source: 'qa_matrix',
      }, dir)
      expect(second.created).toBe(false)
      expect(second.question.id).toBe(first.question.id)

      const view = await collectQuestions('P-3', dir)
      expect(view.open).toHaveLength(1)
      expect(questionIdentity(view.open[0])).toBe(questionIdentity({
        question: '¿Aplica la decisión?', owner: 'human',
      }))
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('answer materializa una pregunta de open_questions antes de responderla', async () => {
    const dir = tmp()
    try {
      await ensureTicketState('P-5', { cwd: dir })
      mkdirSync(join(dir, 'progress', 'P-5'), { recursive: true })
      writeFileSync(join(dir, 'progress', 'P-5', 'impl.json'), JSON.stringify({
        open_questions: [{ id: 'art-q-1', description: '¿Migramos el campo?', impact: 'blocks_progress', owner: 'human' }],
      }), 'utf8')

      const view = await collectQuestions('P-5', dir)
      const artifact = view.open.find(item => item.origin === 'artifact')
      expect(artifact).toBeTruthy()

      const answered = await answerQuestion('P-5', artifact.id, 'Sí', { by: 'human' }, dir)
      expect(answered.question.status).toBe('answered')
      expect(answered.question.artifact).toBe('progress/P-5/impl.json')
      const state = await readTicketState('P-5', dir)
      expect(state.questions).toHaveLength(1)
      expect(state.questions[0]).toMatchObject({ status: 'answered', answer: 'Sí' })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('consumeAnsweredQuestions consume solo las respondidas', async () => {
    const dir = tmp()
    try {
      await ensureTicketState('P-4', { cwd: dir })
      const a = await askQuestion('P-4', { question: 'A', owner: 'human' }, dir)
      const b = await askQuestion('P-4', { question: 'B', owner: 'human' }, dir)
      await answerQuestion('P-4', a.question.id, 'sí', {}, dir)
      await answerQuestion('P-4', b.question.id, 'no', {}, dir)

      const consumed = await consumeAnsweredQuestions('P-4', { by: 'leader' }, dir)
      expect(consumed.changed).toBe(true)
      expect(consumed.questions).toHaveLength(2)
      const state = await readTicketState('P-4', dir)
      expect(state.questions.every(item => item.status === 'consumed')).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('collectQuestions une state y open_questions sin duplicar', async () => {
    const dir = tmp()
    try {
      await ensureTicketState('P-2', { cwd: dir })
      mkdirSync(join(dir, 'progress', 'P-2'), { recursive: true })
      writeFileSync(join(dir, 'progress', 'P-2', 'discovery.json'), JSON.stringify({
        open_questions: [
          { description: '¿Aplica la decisión?', impact: 'blocks_progress', owner: 'human' },
          { description: '¿Documentar en architecture o runbook?', impact: 'conditions_result', owner: 'human' },
        ],
      }), 'utf8')
      const fingerprint = questionFingerprint({
        question: '¿Aplica la decisión?',
        owner: 'human',
        artifact: 'progress/P-2/discovery.json',
        source: 'discovery',
      })
      await askQuestion('P-2', {
        question: '¿Aplica la decisión?',
        owner: 'human',
        artifact: 'progress/P-2/discovery.json',
        source: 'discovery',
      }, dir)
      const view = await collectQuestions('P-2', dir)
      expect(view.open).toHaveLength(2)
      expect(view.open.some(item => item.fingerprint === fingerprint)).toBe(true)
      expect(view.open.some(item => item.question === '¿Documentar en architecture o runbook?')).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
