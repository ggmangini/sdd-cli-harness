import { jest } from '@jest/globals'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const doTransition = jest.fn()
const getTicket = jest.fn()
const addComment = jest.fn()

jest.unstable_mockModule('../../src/jira/client.js', () => ({
  doTransition,
  getTicket,
  addComment,
}))

const { transition } = await import('../../src/jira/transitions.js')

function makeDir({ doneTransition = '31', required = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'harness-transition-'))
  mkdirSync(join(dir, 'progress'), { recursive: true })
  writeFileSync(join(dir, 'harness.config.json'), JSON.stringify({
    project: { name: 'demo', jira_project: 'DEMO', github_repo: '' },
    resources: { min_free_ram_gb: 4 },
    jira: {
      filter_by_assignee: true,
      status_map: {},
      excluded_statuses: [],
      architecture_epic_id: null,
      transitions: { in_review: null, in_progress: null, qa_status: null, reopen: null, done: doneTransition },
      transitions_required: required,
    },
    graphify: { enabled: false },
  }))
  writeFileSync(join(dir, 'feature_list.json'), JSON.stringify([{
    id: 'P-1', name: 'one', status: 'in_progress', jira_id: 'P-1',
    jira_status: 'In QA', ticket_type: 'Story',
  }]))
  return dir
}

describe('transition + caché Jira', () => {
  afterEach(() => {
    doTransition.mockReset()
    getTicket.mockReset()
    addComment.mockReset()
  })

  test('transición exitosa actualiza la caché con la lectura real, no con el slot', async () => {
    const dir = makeDir()
    try {
      doTransition.mockResolvedValue({})
      getTicket.mockResolvedValue({ fields: { status: { name: 'Done' } } })
      const res = await transition('P-1', 'done', 'close', dir)
      expect(res.success).toBe(true)
      expect(res.method).toBe('transition')
      expect(res.jira_status).toBe('Done')
      const features = JSON.parse(readFileSync(join(dir, 'feature_list.json'), 'utf8'))
      expect(features[0].jira_status).toBe('Done')
      expect(features[0].status).toBe('in_progress') // fase local intacta
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('fallback por comentario no inventa estado: cachea la lectura real', async () => {
    const dir = makeDir()
    try {
      doTransition.mockRejectedValue(new Error('transition not available'))
      addComment.mockResolvedValue({})
      getTicket.mockResolvedValue({ fields: { status: { name: 'In QA' } } })
      const res = await transition('P-1', 'done', 'close', dir)
      expect(res.success).toBe(false)
      expect(res.method).toBe('comment_fallback')
      expect(res.jira_status).toBe('In QA')
      const features = JSON.parse(readFileSync(join(dir, 'feature_list.json'), 'utf8'))
      expect(features[0].jira_status).toBe('In QA')
      expect(features[0].status).toBe('in_progress')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('sin transición configurada usa comentario y cachea la lectura', async () => {
    const dir = makeDir({ doneTransition: null })
    try {
      addComment.mockResolvedValue({})
      getTicket.mockResolvedValue({ fields: { status: { name: 'In QA' } } })
      const res = await transition('P-1', 'done', 'close', dir)
      expect(res.success).toBe(false)
      expect(res.method).toBe('comment_fallback')
      expect(res.jira_status).toBe('In QA')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('A-41: transición obligatoria sin configurar bloquea', async () => {
    const dir = makeDir({ doneTransition: null, required: ['done'] })
    try {
      await expect(transition('P-1', 'done', 'close', dir)).rejects.toThrow(/obligatoria/)
      expect(addComment).not.toHaveBeenCalled()
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('si ni transición ni comentario funcionan, reporta comment_failed y no inventa', async () => {
    const dir = makeDir()
    try {
      doTransition.mockRejectedValue(new Error('transition not available'))
      addComment.mockRejectedValue(new Error('network down'))
      getTicket.mockRejectedValue(new Error('network down'))
      const res = await transition('P-1', 'done', 'close', dir)
      expect(res.success).toBe(false)
      expect(res.method).toBe('comment_failed')
      expect(res.jira_status).toBe(null)
      const features = JSON.parse(readFileSync(join(dir, 'feature_list.json'), 'utf8'))
      expect(features[0].jira_status).toBe('In QA')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
