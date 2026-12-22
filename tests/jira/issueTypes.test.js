import { resolveIssueType } from '../../src/jira/client.js'

describe('resolveIssueType', () => {
  test('A-26: normaliza Sub-task a Subtask (default Jira)', () => {
    expect(resolveIssueType('Sub-task')).toBe('Subtask')
    expect(resolveIssueType('Subtask')).toBe('Subtask')
  })

  test('el mapeo del proyecto manda sobre el default', () => {
    expect(resolveIssueType('Sub-task', { 'Sub-task': 'Subtarea' })).toBe('Subtarea')
    expect(resolveIssueType('Story', { Story: 'Historia' })).toBe('Historia')
  })

  test('sin mapeo devuelve el nombre pedido; vacío cae a Task', () => {
    expect(resolveIssueType('Bug')).toBe('Bug')
    expect(resolveIssueType('')).toBe('Task')
  })
})
