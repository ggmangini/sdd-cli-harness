import { jest } from '@jest/globals'
import os from 'os'
import { join } from 'path'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'fs/promises'

const getLinkedIssues = jest.fn()
const getTicket = jest.fn()

jest.unstable_mockModule('../../src/jira/client.js', () => ({
  getLinkedIssues,
  getTicket,
}))

const { checkMergeGate } = await import('../../src/gates/checkpoint.js')
const { writeMatrixApproval } = await import('../../src/jira/reconcile.js')

function link(key) {
  return {
    id: `L-${key}`,
    type: { name: 'tests' },
    inwardIssue: { key, fields: { issuetype: { name: 'Test' } } },
  }
}

function ticket(key, summary, status = 'To Do', labels = ['harness:ready', 'harness:tc-automated']) {
  return {
    key,
    fields: {
      summary,
      description: { type: 'doc', version: 1, content: [] },
      status: { name: status },
      labels,
    },
  }
}

async function setup(qaMatrix, linked, { approval = null } = {}) {
  const cwd = await mkdtemp(join(os.tmpdir(), 'harness-merge-gate-'))
  await mkdir(join(cwd, 'progress', 'PROJ-1'), { recursive: true })
  await writeFile(join(cwd, 'progress', 'PROJ-1', 'qa_matrix.json'), JSON.stringify(qaMatrix))
  await writeFile(join(cwd, 'feature_list.json'), JSON.stringify([{
    id: 'PROJ-1', name: 'one', status: 'in_progress',
    jira_id: 'PROJ-1', jira_status: 'In Progress', ticket_type: 'Story',
    ...(approval ? { qa_approval: approval } : {}),
  }]))
  await writeFile(join(cwd, 'progress', 'PROJ-1', 'review.json'), JSON.stringify({ approved: true, findings: [] }))
  getLinkedIssues.mockResolvedValue(linked.map(l => link(l.key)))
  getTicket.mockImplementation(async key => {
    const item = linked.find(l => l.key === key)
    if (!item) throw new Error(`404 ${key}`)
    return ticket(key, item.summary, item.status, item.labels)
  })
  return cwd
}

const qa = {
  feature: 'PROJ-1',
  automated_tests: [{ name: 'AT-1' }],
  manual_tests: [],
}

describe('checkMergeGate — matriz como contrato', () => {
  let cwd

  afterEach(async () => {
    if (cwd) await rm(cwd, { recursive: true, force: true })
    cwd = null
    getLinkedIssues.mockReset()
    getTicket.mockReset()
  })

  test('TC activo pendiente → bloquea', async () => {
    cwd = await setup(qa, [{ key: 'PROJ-10', summary: '[AUTOMATED] AT-1', status: 'To Do' }])
    const res = await checkMergeGate('PROJ-1', 'PROJ-1', cwd)
    expect(res.passed).toBe(false)
    expect(res.errors.join(' ')).toContain('Open test cases')
  })

  test('TC activo Pass → pasa', async () => {
    cwd = await setup(qa, [{ key: 'PROJ-10', summary: '[AUTOMATED] AT-1', status: 'Pass' }])
    const res = await checkMergeGate('PROJ-1', 'PROJ-1', cwd)
    expect(res.passed).toBe(true)
  })

  test('review mode delta con delta_files vacío se normaliza a full (CLI-34-08)', async () => {
    cwd = await setup(qa, [{ key: 'PROJ-10', summary: '[AUTOMATED] AT-1', status: 'Pass' }])
    await writeFile(join(cwd, 'progress', 'PROJ-1', 'review.json'), JSON.stringify({
      approved: true, findings: [], mode: 'delta', delta_files: [],
    }))
    const res = await checkMergeGate('PROJ-1', 'PROJ-1', cwd)
    expect(res.passed).toBe(true)
  })

  test('test de la matriz sin TC → bloquea', async () => {
    cwd = await setup(qa, [])
    const res = await checkMergeGate('PROJ-1', 'PROJ-1', cwd)
    expect(res.passed).toBe(false)
    expect(res.errors.join(' ')).toContain('sin TC linkeado')
  })

  test('huérfano To Do fuera de la matriz → no bloquea', async () => {
    cwd = await setup(qa, [
      { key: 'PROJ-10', summary: '[AUTOMATED] AT-1', status: 'Pass' },
      { key: 'PROJ-11', summary: '[AUTOMATED] AT-VIEJO', status: 'To Do' },
    ])
    const res = await checkMergeGate('PROJ-1', 'PROJ-1', cwd)
    expect(res.passed).toBe(true)
  })

  test('matriz vacía + exención registrada + huérfano → no bloquea', async () => {
    cwd = await setup(
      { feature: 'PROJ-1', automated_tests: [], manual_tests: [] },
      [{ key: 'PROJ-11', summary: '[AUTOMATED] AT-VIEJO', status: 'To Do' }],
      { approval: { exemption: { reason: 'ticket solo documentación', approved_by: 'tester', approved_at: '2026-01-01T00:00:00.000Z' } } }
    )
    const res = await checkMergeGate('PROJ-1', 'PROJ-1', cwd)
    expect(res.passed).toBe(true)
  })

  test('matriz vacía sin exención → bloquea', async () => {
    cwd = await setup(
      { feature: 'PROJ-1', automated_tests: [], manual_tests: [] },
      []
    )
    const res = await checkMergeGate('PROJ-1', 'PROJ-1', cwd)
    expect(res.passed).toBe(false)
    expect(res.errors.join(' ')).toContain('exención')
  })

  test('matriz modificada después del sello → bloquea con delta', async () => {
    const approved = {
      feature: 'PROJ-1',
      automated_tests: [{ name: 'AT-1', check: 'node -e "process.exit(0)"' }],
      manual_tests: [],
    }
    cwd = await setup(approved, [{ key: 'PROJ-10', summary: '[AUTOMATED] AT-1', status: 'Pass' }])
    await writeMatrixApproval('PROJ-1', approved, cwd)
    const changed = {
      ...approved,
      automated_tests: [{ name: 'AT-1', check: 'node -e "process.exit(1)"' }],
    }
    await writeFile(join(cwd, 'progress', 'PROJ-1', 'qa_matrix.json'), JSON.stringify(changed))

    const res = await checkMergeGate('PROJ-1', 'PROJ-1', cwd)
    expect(res.passed).toBe(false)
    expect(res.errors.join(' ')).toMatch(/cambió después de la aprobación/)
    expect(res.errors.join(' ')).toContain('modificado')
  })

  test('aprobación manipulada con sello válido → bloquea por integridad', async () => {
    cwd = await setup(qa, [{ key: 'PROJ-10', summary: '[AUTOMATED] AT-1', status: 'Pass' }])
    await writeMatrixApproval('PROJ-1', qa, cwd)
    const sidecar = join(cwd, 'progress', 'PROJ-1', 'qa_approval.json')
    const data = JSON.parse(await readFile(sidecar, 'utf8'))
    data.tests = {}
    await writeFile(sidecar, JSON.stringify(data))

    const res = await checkMergeGate('PROJ-1', 'PROJ-1', cwd)
    expect(res.passed).toBe(false)
    expect(res.errors.join(' ')).toMatch(/no coincide con los tests activos/)
  })
})
