import { cacheHeader, parseCacheHeader, isCacheValid } from '../../src/graphify/contextCache.js'

describe('context cache versionado (M26.3)', () => {
  test('header y parse', () => {
    const header = cacheHeader({ generation: 2 })
    expect(header).toContain('context_cache_version=2')
    expect(header).toContain('chunker_version=2')
    expect(header).toContain('generation=2')
    expect(parseCacheHeader(header)).toMatchObject({ context_cache_version: '2', chunker_version: '2', generation: '2' })
  })

  test('válido si coincide con el índice activo', () => {
    const header = cacheHeader({ generation: 2 })
    expect(isCacheValid({ header, activeState: { active_generation: 2 } })).toBe(true)
    expect(isCacheValid({ header, activeState: { active_generation: 1 } })).toBe(false)
  })

  test('sin header → inválido (cache legado)', () => {
    expect(isCacheValid({ header: null })).toBe(false)
  })

  test('needs_reindex → inválido', () => {
    const status = { context_cache_version: 2, chunker_version: 2, generation: 2, status: 'needs_reindex' }
    expect(isCacheValid({ status, activeState: { active_generation: 2 } })).toBe(false)
  })
})
