import { jest } from '@jest/globals'
import os from 'os'
import { join } from 'path'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'fs/promises'

let tickets = new Map()
let links = []

const createIssue = jest.fn()
const getTicket = jest.fn()
const getChildren = jest.fn(async () => [])
const getLinkedIssues = jest.fn()
const addIssueLink = jest.fn()
const deleteIssueLink = jest.fn()
const updateIssue = jest.fn()
const addComment = jest.fn(async () => {})

jest.unstable_mockModule('../../src/jira/client.js', () => ({
  createIssue,
  getTicket,
  getChildren,
  getLinkedIssues,
  addIssueLink,
  deleteIssueLink,
  updateIssue,
  addComment,
}))

const { reconcileTestCases, applyReconciliation } = await import('../../src/jira/reconcile.js')
const { testCaseContent } = await import('../../src/jira/testCases.js')

function seedTicket(key, summary, labels, description) {
  tickets.set(key, {
    key,
    fields: { summary, status: { name: 'To Do' }, labels, description },
  })
}

function seedLink(parent, key) {
  links.push({
    id: `L-${key}`,
    type: { name: 'tests' },
    inwardIssue: { key, fields: { issuetype: { name: 'Test' } } },
    outwardIssue: { key: parent },
  })
}

function matrixWith(test) {
  return { feature: 'PROJ-1', automated_tests: [test], manual_tests: [] }
}

async function setupFeature(testCases = []) {
  const cwd = await mkdtemp(join(os.tmpdir(), 'harness-reconcile-'))
  await mkdir(join(cwd, 'progress', 'PROJ-1'), { recursive: true })
  await writeFile(join(cwd, 'feature_list.json'), JSON.stringify([{
    id: 'PROJ-1',
    name: 'Test',
    jira_id: 'PROJ-1',
    jira_status: 'To Do',
    ticket_type: 'Story',
    status: 'in_progress',
    test_cases: testCases,
  }]))
  return cwd
}

describe('applyReconciliation', () => {
  let cwd

  beforeEach(() => {
    tickets = new Map()
    links = []
    createIssue.mockReset()
    getTicket.mockReset()
    getChildren.mockReset().mockResolvedValue([])
    getLinkedIssues.mockReset()
    addIssueLink.mockReset()
    deleteIssueLink.mockReset()
    updateIssue.mockReset()
    addComment.mockReset()

    getLinkedIssues.mockImplementation(async parent =>
      links.filter(l => l.outwardIssue?.key === parent || l.inwardIssue?.key === parent)
    )
    getTicket.mockImplementation(async key => tickets.get(key))
    createIssue.mockImplementation(async fields => {
      const key = `PROJ-${100 + tickets.size}`
      tickets.set(key, {
        key,
        fields: {
          summary: fields.summary,
          description: fields.description,
          status: { name: 'To Do' },
          labels: fields.labels,
        },
      })
      return { key }
    })
    addIssueLink.mockImplementation(async (tcKey, parentKey) => {
      links.push({
        id: `L-${tcKey}`,
        type: { name: 'tests' },
        inwardIssue: { key: tcKey, fields: { issuetype: { name: 'Test' } } },
        outwardIssue: { key: parentKey },
      })
    })
    deleteIssueLink.mockImplementation(async id => {
      links = links.filter(l => l.id !== id)
    })
    updateIssue.mockImplementation(async (key, fields) => {
      Object.assign(tickets.get(key).fields, fields)
    })
  })

  afterEach(async () => {
    if (cwd) await rm(cwd, { recursive: true, force: true })
    cwd = null
  })

  test('crea el TC faltante y anota la matriz', async () => {
    cwd = await setupFeature([])
    const test = { name: 'AT-1', steps: 'paso', expected: 'ok', granularity: ['unit'], check: 'npm test' }
    const matrix = matrixWith(test)
    const plan = reconcileTestCases(matrix, [])

    const applied = await applyReconciliation(plan, {
      matrix,
      parentTicketId: 'PROJ-1',
      featureId: 'PROJ-1',
      cwd,
    })

    expect(createIssue).toHaveBeenCalledTimes(1)
    expect(addIssueLink).toHaveBeenCalledTimes(1)
    expect(applied.created).toHaveLength(1)
    expect(applied.matrix.automated_tests[0].jira_test_case_id).toBe(applied.created[0].id)
    expect(applied.missing).toEqual([])
  })

  test('actualiza un TC existente cuando cambian steps/expected', async () => {
    cwd = await setupFeature(['PROJ-10'])
    const old = { name: 'AT-1', steps: 'viejo', expected: 'viejo', granularity: [], check: '' }
    const oldContent = testCaseContent(old, 'automated')
    seedTicket('PROJ-10', oldContent.summary, oldContent.labels, oldContent.description)
    seedLink('PROJ-1', 'PROJ-10')

    const test = { name: 'AT-1', steps: 'nuevo', expected: 'nuevo', granularity: [], check: '' }
    const matrix = matrixWith(test)
    const linked = [{
      id: 'PROJ-10',
      summary: oldContent.summary,
      description: oldContent.description,
      labels: oldContent.labels,
      status: 'To Do',
    }]
    const plan = reconcileTestCases(matrix, linked)

    const applied = await applyReconciliation(plan, {
      matrix,
      parentTicketId: 'PROJ-1',
      featureId: 'PROJ-1',
      cwd,
    })

    expect(plan.update).toHaveLength(1)
    expect(updateIssue).toHaveBeenCalled()
    expect(applied.updated).toEqual(['PROJ-10'])
    expect(applied.matrix.automated_tests[0].jira_test_case_id).toBe('PROJ-10')
  })

  test('retira un huérfano gestionado y no toca el activo', async () => {
    cwd = await setupFeature(['PROJ-10', 'PROJ-OLD'])
    const activeContent = testCaseContent(
      { name: 'AT-1', steps: 'paso', expected: 'ok', granularity: [], check: '' },
      'automated'
    )
    seedTicket('PROJ-10', activeContent.summary, activeContent.labels, activeContent.description)
    seedTicket(
      'PROJ-OLD',
      '[AUTOMATED] AT-VIEJO',
      ['harness:ready', 'harness:tc-automated'],
      activeContent.description
    )
    seedLink('PROJ-1', 'PROJ-10')
    seedLink('PROJ-1', 'PROJ-OLD')

    const matrix = matrixWith({ name: 'AT-1', steps: 'paso', expected: 'ok', granularity: [], check: '' })
    const linked = [
      {
        id: 'PROJ-10',
        summary: activeContent.summary,
        description: activeContent.description,
        labels: activeContent.labels,
        status: 'To Do',
      },
      {
        id: 'PROJ-OLD',
        summary: '[AUTOMATED] AT-VIEJO',
        description: activeContent.description,
        labels: ['harness:ready', 'harness:tc-automated'],
        status: 'To Do',
      },
    ]
    const plan = reconcileTestCases(matrix, linked)

    const applied = await applyReconciliation(plan, {
      matrix,
      parentTicketId: 'PROJ-1',
      featureId: 'PROJ-1',
      cwd,
    })

    expect(plan.retire.map(tc => tc.id)).toEqual(['PROJ-OLD'])
    expect(deleteIssueLink).toHaveBeenCalledWith('L-PROJ-OLD')
    expect(deleteIssueLink).not.toHaveBeenCalledWith('L-PROJ-10')
    expect(applied.retired.map(tc => tc.id)).toEqual(['PROJ-OLD'])
    expect(tickets.get('PROJ-OLD').fields.labels).toContain('harness:retired')
    expect(addComment).toHaveBeenCalled()
    const features = JSON.parse(await readFile(join(cwd, 'feature_list.json'), 'utf8'))
    expect(features[0].test_cases).toEqual(['PROJ-10'])
  })
})
