import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'fs'
import { spawnSync } from 'child_process'
import { tmpdir } from 'os'
import { join } from 'path'
import { ensureTicketState, mutateTicketState, readTicketState } from '../../src/state/ticketState.js'
import {
  resolveTicket,
  upsertQuestion,
  cancelQuestion,
} from '../../src/scaffold/assets/harness-questions-lib.mjs'
import {
  ensureWatchdogArtifacts,
  checkWatchdogArtifacts,
  getQuestionsPlugin,
  getQuestionsLib,
  getQuestionsContract,
  getClaudeQuestionHook,
} from '../../src/scaffold/watchdogArtifacts.js'

function tmp() {
  return mkdtempSync(join(tmpdir(), 'harness-questions-plugin-'))
}

function featureList(dir, items) {
  writeFileSync(join(dir, 'feature_list.json'), JSON.stringify(items), 'utf8')
}

describe('plugin de preguntas OpenCode', () => {
  test('resuelve el ticket activo desde feature_list y current.md', () => {
    const dir = tmp()
    try {
      featureList(dir, [
        { jira_id: 'P-1', status: 'spec_ready', name: 'Uno' },
        { jira_id: 'P-2', status: 'in_progress', name: 'Dos' },
      ])
      expect(resolveTicket(dir)).toBe('P-2')
      rmSync(join(dir, 'feature_list.json'))
      mkdirSync(join(dir, 'progress'), { recursive: true })
      writeFileSync(join(dir, 'progress', 'current.md'), '# X\n\n**Ticket:** P-3\n')
      expect(resolveTicket(dir)).toBe('P-3')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('upsert deduplica por pregunta+dueño, responde y escribe historial', async () => {
    const dir = tmp()
    try {
      await ensureTicketState('P-1', { cwd: dir })
      const first = await upsertQuestion('P-1', { id: 'form-1', title: '¿Aplica la decisión?' }, undefined, dir)
      expect(first.created).toBe(true)
      const second = await upsertQuestion('P-1', { id: 'form-2', title: '  ¿Aplica la decisión? ' }, undefined, dir)
      expect(second.created).toBe(false)
      expect(second.question.id).toBe(first.question.id)

      const answered = await upsertQuestion('P-1', { id: 'form-2' }, 'Sí', dir)
      expect(answered.question.status).toBe('answered')
      expect(answered.question.answer).toBe('Sí')

      const state = await readTicketState('P-1', dir)
      expect(state.questions).toHaveLength(1)
      expect(state.questions[0].status).toBe('answered')
      expect(readFileSync(join(dir, 'progress', 'history.md'), 'utf8')).toContain('[A] human:')
      expect(existsSync(join(dir, 'progress', 'P-1', 'questions.json'))).toBe(false)
      expect(existsSync(join(dir, 'progress', 'P-1', 'state.json.lock'))).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('upsert deduplica contra open_questions del artefacto', async () => {
    const dir = tmp()
    try {
      await ensureTicketState('P-1', { cwd: dir })
      writeFileSync(join(dir, 'progress', 'P-1', 'impl.json'), JSON.stringify({
        open_questions: [{ description: '¿Migramos el campo?', impact: 'blocks_progress', owner: 'human' }],
      }), 'utf8')

      const result = await upsertQuestion('P-1', { id: 'form-7', title: '¿Migramos el campo?' }, undefined, dir)
      expect(result.created).toBe(true)
      expect(result.question.artifact).toBe('progress/P-1/impl.json')
      expect(result.question.source).toBe('impl')
      expect(result.question.impact).toBe('blocks_progress')

      const state = await readTicketState('P-1', dir)
      expect(state.questions).toHaveLength(1)
      expect(state.questions[0].artifact).toBe('progress/P-1/impl.json')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('una pregunta consumida no bloquea un formulario nuevo con el mismo texto', async () => {
    const dir = tmp()
    try {
      await ensureTicketState('P-1', { cwd: dir })
      const first = await upsertQuestion('P-1', { id: 'form-1', title: '¿Seguimos?' }, undefined, dir)
      await mutateTicketState('P-1', current => ({
        ...current,
        questions: (current.questions ?? []).map(item => item.id === first.question.id
          ? { ...item, status: 'consumed' }
          : item),
      }), dir)

      const second = await upsertQuestion('P-1', { id: 'form-2', title: '¿Seguimos?' }, undefined, dir)
      expect(second.created).toBe(true)
      expect(second.question.id).not.toBe(first.question.id)
      const state = await readTicketState('P-1', dir)
      expect(state.questions).toHaveLength(2)
      expect(state.questions.find(item => item.id === second.question.id).status).toBe('open')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('cancel marca la pregunta y no la deja abierta', async () => {
    const dir = tmp()
    try {
      await ensureTicketState('P-1', { cwd: dir })
      await upsertQuestion('P-1', { id: 'form-9', title: '¿Seguimos?' }, undefined, dir)
      const cancelled = await cancelQuestion('P-1', 'form-9', dir)
      expect(cancelled.question.status).toBe('cancelled')
      const state = await readTicketState('P-1', dir)
      expect(state.questions[0].status).toBe('cancelled')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('el plugin usa el helper compartido y no require', () => {
    const plugin = getQuestionsPlugin()
    expect(plugin).toContain("from './questions.mjs'")
    expect(plugin).not.toContain('require(')
    expect(getQuestionsLib()).toContain('withStateLock')
    expect(getQuestionsLib()).toContain('appendHistory')
    expect(getQuestionsLib()).toContain("from './question-contract.mjs'")
    expect(getQuestionsContract()).toContain('questionIdentity')
  })

  test('el hook Claude deniega AskUserQuestion a subagentes', () => {
    const hook = getClaudeQuestionHook()
    expect(hook).toContain('AskUserQuestion')
    expect(hook).toContain('agent_type')
    expect(hook).toContain('permissionDecision')
    expect(hook).toContain('deny')
  })

  test('el hook Claude captura la respuesta del leader en state', async () => {
    const dir = tmp()
    try {
      await ensureTicketState('P-1', { cwd: dir })
      featureList(dir, [{
        id: 'id-1', name: 'Ticket', status: 'in_progress', jira_id: 'P-1',
        jira_status: 'In Progress', ticket_type: 'Story',
      }])
      const written = await ensureWatchdogArtifacts(dir)
      const result = spawnSync(process.execPath, [written.questionHookPath, 'capture'], {
        cwd: dir,
        input: JSON.stringify({
          tool_name: 'AskUserQuestion',
          session_id: 's1',
          tool_input: { question: '¿Capturada por Claude?' },
          tool_response: { answer: 'Sí' },
        }),
        encoding: 'utf8',
      })
      expect(result.status).toBe(0)
      const state = await readTicketState('P-1', dir)
      expect(state.questions).toHaveLength(1)
      expect(state.questions[0]).toMatchObject({
        status: 'answered',
        question: '¿Capturada por Claude?',
        answer: 'Sí',
      })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('el hook generado corre en Node y deniega solo al subagente', async () => {
    const dir = tmp()
    try {
      const written = await ensureWatchdogArtifacts(dir)
      const subagent = spawnSync(process.execPath, [written.questionHookPath], {
        input: JSON.stringify({ tool_name: 'AskUserQuestion', agent_type: 'subagent' }),
        encoding: 'utf8',
      })
      expect(subagent.stdout).toContain('"permissionDecision":"deny"')
      expect(subagent.stdout).toContain('Only the leader asks')

      const leader = spawnSync(process.execPath, [written.questionHookPath], {
        input: JSON.stringify({ tool_name: 'AskUserQuestion' }),
        encoding: 'utf8',
      })
      expect(leader.stdout.trim()).toBe('')

      const cli = spawnSync(process.execPath, [written.questionHookPath], {
        input: JSON.stringify({
          tool_name: 'Bash',
          agent_type: 'subagent',
          tool_input: { command: 'harness questions ask --question x' },
        }),
        encoding: 'utf8',
      })
      expect(cli.stdout).toContain('Only the leader runs harness questions')

      const normalBash = spawnSync(process.execPath, [written.questionHookPath], {
        input: JSON.stringify({
          tool_name: 'Bash',
          agent_type: 'subagent',
          tool_input: { command: 'npm test' },
        }),
        encoding: 'utf8',
      })
      expect(normalBash.stdout.trim()).toBe('')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('ensure escribe el helper y check no reporta drift', async () => {
    const dir = tmp()
    try {
      const written = await ensureWatchdogArtifacts(dir)
      expect(written.questionLibPath.endsWith(join('harness-questions', 'questions.mjs'))).toBe(true)
      expect(existsSync(written.questionLibPath)).toBe(true)
      expect(written.questionContractPath.endsWith(join('harness-questions', 'question-contract.mjs'))).toBe(true)
      expect(existsSync(written.questionContractPath)).toBe(true)
      const drift = await checkWatchdogArtifacts(dir)
      expect(drift.missing).toEqual([])
      expect(drift.different).toEqual([])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
