import { staleCollectionIds } from '../../src/graphify/client.js'

describe('Graphify — purga de chunks', () => {
  test('elimina archivos excluidos y ids legacy, conserva los vigentes', () => {
    const ids = ['docs/a.md#0', 'docs/a.md#1', 'docs/b.md#0', '.claude/x.md#0', 'viejo.md']
    const metas = [
      { base_id: 'docs/a.md' },
      { base_id: 'docs/a.md' },
      { base_id: 'docs/b.md' },
      { base_id: '.claude/x.md' },
      {},
    ]
    const keep = new Set(['docs/a.md', 'docs/b.md'])
    expect(staleCollectionIds(ids, metas, keep)).toEqual([
      '.claude/x.md#0',
      'viejo.md',
    ])
  })

  test('elimina el id legacy de un archivo que sigue vigente (proyecto)', () => {
    expect(staleCollectionIds(['docs/a.md', 'docs/a.md#0'], [{}, { base_id: 'docs/a.md' }], new Set(['docs/a.md'])))
      .toEqual(['docs/a.md'])
  })

  test('preserveLegacy conserva un id legacy del core si su base existe en disco', () => {
    const keep = new Set(['person-tipo-contacto.field_v4', 'person-tipo-contacto.field_v4_core'])
    expect(staleCollectionIds(
      ['person-tipo-contacto.field_v4', 'person-tipo-contacto.field_v4_core#0'],
      [{}, { base_id: 'person-tipo-contacto.field_v4_core' }],
      keep,
      { preserveLegacy: true }
    )).toEqual([])
  })
})
