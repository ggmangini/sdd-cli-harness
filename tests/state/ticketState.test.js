import { mkdtempSync, writeFileSync, rmSync, mkdirSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  defaultTicketState,
  ensureTicketState,
  readTicketState,
  updateTicketState,
  setGate,
  recordGateApproval,
  recordGateFailure,
  recordCheckResult,
  markTicketDone,
  ticketPhase,
  pendingSteps,
  ticketStatePath,
} from '../../src/state/ticketState.js'
import { readMergeState, writeMergeState } from '../../src/state/mergeState.js'

function makeDir() {
  return mkdtempSync(join(tmpdir(), 'harness-ticket-state-'))
}

describe('ticketState', () => {
  test('crea state.json durable y lo lee', async () => {
    const dir = makeDir()
    try {
      const state = await ensureTicketState('P-1', { cwd: dir })
      expect(state.ticket).toBe('P-1')
      expect(state.gates.docs.status).toBe('pending')
      expect(readFileSync(ticketStatePath('P-1', dir), 'utf8')).toContain('"P-1"')
      expect((await readTicketState('P-1', dir)).version).toBe(1)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('migra feature_list y merge_state legado', async () => {
    const dir = makeDir()
    try {
      mkdirSync(join(dir, 'progress', 'P-1'), { recursive: true })
      writeFileSync(join(dir, 'feature_list.json'), JSON.stringify([{
        id: 'P-1', name: 'one', status: 'in_progress', jira_id: 'P-1',
        jira_status: 'In Progress', ticket_type: 'Story',
        discovery_done: true, impl_done: true, review_done: true,
      }]))
      writeFileSync(join(dir, 'progress', 'P-1', 'merge_state.json'), JSON.stringify({
        feature: 'P-1', merged: true, pr: 20, tag: 'v1.2.3',
      }))
      const state = await ensureTicketState('P-1', { cwd: dir })
      expect(state.gates.docs.status).toBe('ready')
      expect(state.gates.tests.status).toBe('approved')
      expect(state.gates.review.status).toBe('approved')
      expect(state.gates.merge.merged).toBe(true)
      expect(state.gates.merge.pr).toBe(20)
      expect(state.gates.merge.phase).toBe('tagged')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('updateTicketState hace merge profundo y conserva gates', async () => {
    const dir = makeDir()
    try {
      await ensureTicketState('P-1', { cwd: dir })
      await updateTicketState('P-1', { gates: { docs: { status: 'approved', input_hash: 'abc' } } }, dir)
      await updateTicketState('P-1', { status: 'in_progress' }, dir)
      const state = await readTicketState('P-1', dir)
      expect(state.status).toBe('in_progress')
      expect(state.gates.docs.status).toBe('approved')
      expect(state.gates.docs.input_hash).toBe('abc')
      expect(state.gates.qa.status).toBe('pending')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('recordGateApproval, checks y done actualizan fase', async () => {
    const dir = makeDir()
    try {
      await ensureTicketState('P-1', { cwd: dir })
      await recordGateApproval('P-1', 'docs', { inputHash: 'h1' }, dir)
      expect(ticketPhase(await readTicketState('P-1', dir))).toBe('qa')
      await recordGateApproval('P-1', 'qa', { inputHash: 'h2' }, dir)
      expect(ticketPhase(await readTicketState('P-1', dir))).toBe('implementation')
      await recordGateApproval('P-1', 'tests', { inputHash: 'h3' }, dir)
      await recordCheckResult('P-1', 'tests', 'AT-1', { status: 'passed' }, dir)
      const state = await readTicketState('P-1', dir)
      expect(state.gates.tests.checks['AT-1'].status).toBe('passed')
      expect(ticketPhase(state)).toBe('merge')
      await markTicketDone('P-1', dir)
      const done = await readTicketState('P-1', dir)
      expect(ticketPhase(done)).toBe('done')
      expect(pendingSteps(done)).toEqual([])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('CLI-6: aprobar un gate limpia failed_at y errors del intento previo', async () => {
    const dir = makeDir()
    try {
      await ensureTicketState('P-1', { cwd: dir })
      await recordGateFailure('P-1', 'tests', { errors: ['boom'] }, dir)
      let state = await readTicketState('P-1', dir)
      expect(state.gates.tests.status).toBe('failed')
      expect(state.gates.tests.failed_at).toBeTruthy()
      expect(state.gates.tests.errors).toEqual(['boom'])

      await recordGateApproval('P-1', 'tests', { inputHash: 'h1' }, dir)
      state = await readTicketState('P-1', dir)
      expect(state.gates.tests.status).toBe('approved')
      expect(state.gates.tests.failed_at).toBeUndefined()
      expect(state.gates.tests.errors).toBeUndefined()
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('writeMergeState refleja el estado en state.json y mantiene el legado', async () => {
    const dir = makeDir()
    try {
      await ensureTicketState('P-1', { cwd: dir })
      await writeMergeState('P-1', { merged: true, pr: 20 }, dir)
      let legacy = await readMergeState('P-1', dir)
      expect(legacy.merged).toBe(true)
      let state = await readTicketState('P-1', dir)
      expect(state.gates.merge.merged).toBe(true)
      expect(state.gates.merge.phase).toBe('merged')

      await writeMergeState('P-1', { tag: 'v1.0.1' }, dir)
      state = await readTicketState('P-1', dir)
      expect(state.gates.merge.tag).toBe('v1.0.1')
      expect(state.gates.merge.phase).toBe('tagged')

      await writeMergeState('P-1', { jira_done: true }, dir)
      state = await readTicketState('P-1', dir)
      expect(state.gates.merge.phase).toBe('jira_done')

      await writeMergeState('P-1', { done: true, bookkeeping: true, closure_pending: false }, dir)
      state = await readTicketState('P-1', dir)
      expect(state.gates.merge.phase).toBe('done')
      expect(state.gates.merge.done).toBe(true)
      legacy = await readMergeState('P-1', dir)
      expect(legacy.done).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('bookkeeping sin Jira Done no se declara jira_done por fase', async () => {
    const dir = makeDir()
    try {
      await ensureTicketState('P-1', { cwd: dir })
      await writeMergeState('P-1', { merged: true, tag: 'v1.0.1', bookkeeping: true }, dir)
      const state = await readTicketState('P-1', dir)
      expect(state.gates.merge.jira_done).toBe(false)
      expect(state.gates.merge.phase).not.toBe('bookkeeping')
      expect(state.gates.merge.phase).not.toBe('done')
      expect(state.gates.merge.done).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('tolera state.json corrupto y crea uno nuevo', async () => {
    const dir = makeDir()
    try {
      mkdirSync(join(dir, 'progress', 'P-1'), { recursive: true })
      writeFileSync(join(dir, 'progress', 'P-1', 'state.json'), '{ roto')
      expect(await readTicketState('P-1', dir)).toBe(null)
      const state = await ensureTicketState('P-1', { cwd: dir })
      expect(state.ticket).toBe('P-1')
      expect((await readTicketState('P-1', dir)).ticket).toBe('P-1')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
