import {
  parseArchWorkItem,
  archWorkItemDecisionPending,
  validateArchWorkItem,
  archWorkItemLabels,
  archWorkItemDescription,
} from '../../src/architecture/workItem.js'

const block = (obj) => `# Architecture Diff\n\n<!-- harness:arch-work-item\n${JSON.stringify(obj)}\n-->\n\n## Section Affected\nAPI\n`

describe('arch work item proposal', () => {
  test('parsea el bloque dentro de arch_diff.md', () => {
    const item = parseArchWorkItem(block({ create: null, summary: 'x' }))
    expect(item).toEqual({ create: null, summary: 'x' })
    expect(parseArchWorkItem('# sin bloque')).toBe(null)
  })

  test('create/harness_ready pendientes', () => {
    expect(archWorkItemDecisionPending({ create: null })).toBe(true)
    expect(archWorkItemDecisionPending({ create: true, harness_ready: null })).toBe(true)
    expect(archWorkItemDecisionPending({ create: true, harness_ready: false })).toBe(false)
    expect(archWorkItemDecisionPending({ create: false })).toBe(false)
  })

  test('valida la info completa solo si create=true', () => {
    expect(validateArchWorkItem({ create: true })).toEqual(expect.arrayContaining([
      'falta type', 'falta summary', 'falta description', 'falta acceptance',
      'falta related_ticket', 'falta parent_feature',
    ]))
    expect(validateArchWorkItem({
      create: true, harness_ready: false, type: 'Task', summary: 's',
      description: 'd', acceptance: 'a', related_ticket: 'P-1', parent_feature: 'P-0',
    })).toEqual([])
    expect(validateArchWorkItem({ create: false })).toEqual([])
  })

  test('labels: harness:arch por defecto, ready solo si se aprobó', () => {
    expect(archWorkItemLabels({ harness_ready: false })).toEqual(['harness:arch'])
    expect(archWorkItemLabels({ harness_ready: true, labels: ['harness:dev', 'harness:ready'] }))
      .toEqual(['harness:dev', 'harness:arch', 'harness:ready'])
  })

  test('description incluye acceptance y vínculos', () => {
    const text = archWorkItemDescription({
      description: 'cambio', acceptance: 'ok', related_ticket: 'P-1', parent_feature: 'P-0',
    })
    expect(text).toContain('cambio')
    expect(text).toContain('Acceptance: ok')
    expect(text).toContain('Related ticket: P-1')
    expect(text).toContain('Parent feature: P-0')
  })
})
