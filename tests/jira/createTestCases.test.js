import { jest } from '@jest/globals'

const createIssue = jest.fn()
const getTicket = jest.fn()
const getChildren = jest.fn(async () => [])
const getLinkedIssues = jest.fn(async () => [])
const addIssueLink = jest.fn(async () => {})
const addTestCase = jest.fn(async () => {})

jest.unstable_mockModule('../../src/jira/client.js', () => ({
  createIssue,
  getTicket,
  getChildren,
  getLinkedIssues,
  addIssueLink,
}))

jest.unstable_mockModule('../../src/state/featureList.js', () => ({
  addTestCase,
}))

const { createTestCasesFromMatrix } = await import('../../src/jira/testCases.js')

function matrix(...names) {
  return {
    automated_tests: names.map(name => ({
      name,
      steps: 'paso',
      expected: 'resultado',
    })),
    manual_tests: [],
  }
}

describe('createTestCasesFromMatrix — link-only', () => {
  beforeEach(() => {
    createIssue.mockReset()
    getTicket.mockReset()
    getChildren.mockReset().mockResolvedValue([])
    getLinkedIssues.mockReset().mockResolvedValue([])
    addIssueLink.mockReset().mockResolvedValue()
    addTestCase.mockReset().mockResolvedValue()
  })

  test('crea sin parent y linkea tests', async () => {
    createIssue.mockResolvedValue({ key: 'PROJ-2' })

    const created = await createTestCasesFromMatrix(matrix('AT-1'), 'PROJ-1', 'PROJ-1', '/tmp/x')

    expect(created).toHaveLength(1)
    expect(createIssue).toHaveBeenCalledTimes(1)
    expect(createIssue.mock.calls[0][0].parent).toBeUndefined()
    expect(addIssueLink).toHaveBeenCalledWith('PROJ-2', 'PROJ-1', 'tests')
  })

  test('varios TCs no generan parent ni un 400 por TC', async () => {
    createIssue
      .mockResolvedValueOnce({ key: 'PROJ-10' })
      .mockResolvedValueOnce({ key: 'PROJ-11' })

    await createTestCasesFromMatrix(matrix('AT-1', 'AT-2'), 'PROJ-1', 'PROJ-1', '/tmp/x')

    expect(createIssue).toHaveBeenCalledTimes(2)
    for (const call of createIssue.mock.calls) {
      expect(call[0].parent).toBeUndefined()
    }
    expect(addIssueLink).toHaveBeenCalledTimes(2)
  })
})
