import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { ensureTicketState, readTicketState } from '../../src/state/ticketState.js'
import {
  registerRun,
  finishRun,
  activeRuns,
  acquireWriterLease,
  releaseWriterLease,
  releaseCommandLease,
  renewWriterLease,
  enforceCommandLease,
  isProcessAlive,
} from '../../src/runtime/supervisor.js'

describe('supervisor de agentes', () => {
  test('registra y cierra runs en state.json sin archivo nuevo', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-supervisor-'))
    try {
      await ensureTicketState('P-1', { cwd: dir })
      const { run } = await registerRun('P-1', { role: 'programador' }, dir)
      expect((await activeRuns('P-1', dir)).map(item => item.run_id)).toContain(run.run_id)
      await finishRun('P-1', run.run_id, { status: 'completed', exitCode: 0 }, dir)
      expect(await activeRuns('P-1', dir)).toHaveLength(0)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('lease bloquea a un segundo escritor y permite liberar', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-supervisor-'))
    try {
      await ensureTicketState('P-2', { cwd: dir })
      const first = await acquireWriterLease('P-2', { owner: 's1' }, dir)
      expect(first.acquired).toBe(true)
      const second = await acquireWriterLease('P-2', { owner: 's2' }, dir)
      expect(second.acquired).toBe(false)
      await releaseWriterLease('P-2', { owner: 's1' }, dir)
      const third = await acquireWriterLease('P-2', { owner: 's2' }, dir)
      expect(third.acquired).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('resuelve el ticket activo y propaga el owner a hijos', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-supervisor-'))
    try {
      await ensureTicketState('P-3', { cwd: dir })
      writeFileSync(join(dir, 'feature_list.json'), JSON.stringify([{
        id: 'id-3', name: 'Ticket', status: 'in_progress', jira_id: 'P-3',
        jira_status: 'In Progress', ticket_type: 'Story',
      }]), 'utf8')

      const parentEnv = {}
      const parent = await enforceCommandLease('approve', [], dir, { env: parentEnv, pid: 111 })
      expect(parent.ticket).toBe('P-3')
      expect(parent.inherited).toBe(false)
      expect(parentEnv.HARNESS_WRITER_OWNER).toBe('cli:111')

      const child = await enforceCommandLease('approve', ['approve', 'tests'], dir, { env: parentEnv, pid: 222 })
      expect(child.inherited).toBe(true)
      expect(child.owner).toBe('cli:111')
      expect(child.acquired).not.toBe(false)

      const state = await readTicketState('P-3', dir)
      expect(state.writer_lease.owner).toBe('cli:111')
      expect(isProcessAlive(state.writer_lease.pid)).toBe(false)
      await releaseCommandLease({ owner: 'cli:111', ticket: 'P-3', runId: parent.runId, cwd: dir })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('questions list no toma lease; ask/answer/consume sí', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-supervisor-'))
    try {
      await ensureTicketState('P-4', { cwd: dir })
      writeFileSync(join(dir, 'feature_list.json'), JSON.stringify([{
        id: 'id-4', name: 'Ticket', status: 'in_progress', jira_id: 'P-4',
        jira_status: 'In Progress', ticket_type: 'Story',
      }]), 'utf8')

      expect(await enforceCommandLease('questions', ['questions', 'list'], dir, { env: {} })).toBeNull()
      const asked = await enforceCommandLease('questions', ['questions', 'ask'], dir, { env: {}, pid: 333 })
      expect(asked.ticket).toBe('P-4')
      await releaseCommandLease({ owner: 'cli:333', ticket: 'P-4', runId: asked.runId, cwd: dir })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('renewWriterLease extiende el lease del mismo owner', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-supervisor-'))
    try {
      await ensureTicketState('P-7', { cwd: dir })
      const acquired = await acquireWriterLease('P-7', { owner: 's1', ttlMs: 1000 }, dir)
      const renewed = await renewWriterLease('P-7', { owner: 's1', ttlMs: 60000 }, dir)
      expect(renewed.renewed).toBe(true)
      expect(Date.parse(renewed.lease.expires_at)).toBeGreaterThan(Date.parse(acquired.lease.expires_at))
      const other = await renewWriterLease('P-7', { owner: 's2' }, dir)
      expect(other.renewed).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('al reclamar un lease viejo cierra runs huérfanos', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-supervisor-'))
    try {
      await ensureTicketState('P-6', { cwd: dir })
      const { run } = await registerRun('P-6', { role: 'qa', owner: 'old', pid: 999999 }, dir)
      const lease = await acquireWriterLease('P-6', { owner: 'new', pid: process.pid }, dir)
      expect(lease.acquired).toBe(true)
      const state = await readTicketState('P-6', dir)
      expect(state.runs.find(item => item.run_id === run.run_id)).toMatchObject({
        status: 'orphaned',
      })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('acciones read-only de tooling no toman lease; las que escriben sí', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-supervisor-'))
    try {
      await ensureTicketState('P-8', { cwd: dir })
      writeFileSync(join(dir, 'feature_list.json'), JSON.stringify([{
        id: 'id-8', name: 'Ticket', status: 'in_progress', jira_id: 'P-8',
        jira_status: 'In Progress', ticket_type: 'Story',
      }]), 'utf8')

      expect(await enforceCommandLease('setup', ['setup', '--check'], dir, { env: {} })).toBeNull()
      expect(await enforceCommandLease('core', ['core', 'show', 'x'], dir, { env: {} })).toBeNull()
      expect(await enforceCommandLease('stash', ['stash', 'list'], dir, { env: {} })).toBeNull()
      expect(await enforceCommandLease('graphify-index', ['graphify-index', '--check'], dir, { env: {} })).toBeNull()

      const write = await enforceCommandLease('setup', ['setup', '--apply'], dir, { env: {}, pid: 444 })
      expect(write.ticket).toBe('P-8')
      await releaseCommandLease({ owner: 'cli:444', ticket: 'P-8', runId: write.runId, cwd: dir })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('finishRun guarda duration y evidencia del run', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-supervisor-'))
    try {
      await ensureTicketState('P-5', { cwd: dir })
      const { run } = await registerRun('P-5', {
        role: 'qa', pid: 999, session_id: 'child-1', parent_session_id: 'parent-1',
      }, dir)
      await finishRun('P-5', run.run_id, {
        status: 'timeout', exitCode: 124, durationMs: 1234, evidence: ['lento'],
        outcome: 'timeout', reason: 'tool_timeout',
      }, dir)
      const state = await readTicketState('P-5', dir)
      const finished = state.runs.find(item => item.run_id === run.run_id)
      expect(finished).toMatchObject({
        status: 'timeout', exit_code: 124, duration_ms: 1234, evidence: ['lento'], pid: 999,
        session_id: 'child-1', parent_session_id: 'parent-1',
        outcome: 'timeout', reason: 'tool_timeout',
      })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
