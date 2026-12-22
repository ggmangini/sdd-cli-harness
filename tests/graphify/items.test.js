import { groupLogicalItems, formatContextItems, safeItemFileName, sectionForChunk } from '../../src/graphify/items.js'

describe('Graphify — ítems lógicos', () => {
  test('reconstruye un artefacto desde sus chunks y conserva el contenido completo', () => {
    const items = [
      { level: 2, content: 'AAAABBBB', metadata: { file: 'docs/a.md', chunk: 0, chunks: 2, name: 'a.md' } },
      { level: 2, content: 'BBBBCCCC', metadata: { file: 'docs/a.md', chunk: 1, chunks: 2, name: 'a.md' } },
    ]
    const logical = groupLogicalItems(items)
    expect(logical).toHaveLength(1)
    expect(logical[0].id).toBe('docs/a.md')
    expect(logical[0].content).toBe('AAAABBBBCCCC')
    expect(logical[0].chunks).toBe(2)
  })

  test('prefiere el artefacto completo sobre los chunks', () => {
    const items = [
      { level: 3, content: 'fragmento', metadata: { name: 'DA-1', version: '1', category: 'decision', chunk: 0 } },
      { level: 3, content: 'decisión completa', metadata: { name: 'DA-1', version: '1', category: 'decision', related_by: 'graph' } },
    ]
    const logical = groupLogicalItems(items)
    expect(logical).toHaveLength(1)
    expect(logical[0].content).toBe('decisión completa')
  })

  test('varias copias de un artefacto completo se entregan una sola vez', () => {
    const full = 'documento completo\n'.repeat(20)
    const items = Array.from({ length: 5 }, () => ({
      level: 2,
      content: full,
      metadata: { file: 'docs/a.md', full_artifact: true, full_chunks: 5 },
      score: 0.8,
    }))
    const logical = groupLogicalItems(items)
    expect(logical).toHaveLength(1)
    expect(logical[0].content).toBe(full)
  })

  test('sectionForChunk devuelve la sección relevante', () => {
    const full = '# Doc\n\n## A\n\nalfa\n\n## B\n\nbeta'
    expect(sectionForChunk(full, 'beta')).toContain('## B')
    expect(sectionForChunk(full, 'beta')).not.toContain('## A')
  })

  test('formatContextItems no recorta contenido', () => {
    const content = 'x'.repeat(5000)
    const text = formatContextItems([{
      id: 'DA-BIG', level: 3, content,
      metadata: { name: 'DA-BIG', category: 'decision', version: '1' },
    }])
    expect(text).toContain(content)
    expect(text).not.toContain('truncado')
  })

  test('safeItemFileName sanea paths y limita longitud', () => {
    expect(safeItemFileName('db/migrations/003.sql')).toBe('db-migrations-003.sql')
    expect(safeItemFileName('a'.repeat(200)).length).toBeLessThanOrEqual(90)
  })
})
