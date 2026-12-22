import {
  resolveContextBudget,
  selectContextItems,
  estimateTokens,
  DEFAULT_CONTEXT_WINDOW_TOKENS,
} from '../../src/graphify/budget.js'

describe('Graphify — presupuesto de contexto', () => {
  test('sin config usa 250k y 15%: 37500 tokens / 150000 chars', () => {
    const budget = resolveContextBudget({})
    expect(budget.context_window_tokens).toBe(DEFAULT_CONTEXT_WINDOW_TOKENS)
    expect(budget.max_context_fraction).toBe(0.15)
    expect(budget.max_tokens).toBe(37500)
    expect(budget.max_chars).toBe(150000)
    expect(budget.max_items).toBe(12)
    expect(budget.defer_dir).toBe('.harness/graphify')
  })

  test('20% de la ventana se respeta', () => {
    const budget = resolveContextBudget({ max_context_fraction: 0.20 })
    expect(budget.max_tokens).toBe(50000)
  })

  test('max_tokens/max_chars explícitos mandan', () => {
    const budget = resolveContextBudget({
      context_window_tokens: 100000,
      max_context_fraction: 0.15,
      max_tokens: 8000,
      max_chars: 32000,
    })
    expect(budget.max_tokens).toBe(8000)
    expect(budget.max_chars).toBe(32000)
  })

  test('selecciona ítems completos y difiere el resto sin cortar', () => {
    const budget = resolveContextBudget({ max_tokens: 100, max_chars: 400, max_items: 2 })
    const items = [
      { id: 'DA-1', level: 3, content: 'a'.repeat(150) },
      { id: 'DA-2', level: 3, content: 'b'.repeat(150) },
      { id: 'DA-3', level: 2, content: 'c'.repeat(150) },
    ]
    const result = selectContextItems(items, budget)
    expect(result.included.map(item => item.id)).toEqual(['DA-3', 'DA-1'])
    expect(result.deferred.map(entry => entry.item.id)).toEqual(['DA-2'])
    expect(result.deferred[0].reason).toBe('max_items')
    expect(result.included[0].content).toBe('c'.repeat(150))
  })

  test('un ítem más grande que el presupuesto se difiere, no se recorta', () => {
    const budget = resolveContextBudget({ max_tokens: 50, max_chars: 200 })
    const result = selectContextItems([
      { id: 'BIG', level: 2, content: 'x'.repeat(500) },
      { id: 'SMALL', level: 2, content: 'y'.repeat(50) },
    ], budget)
    expect(result.included.map(item => item.id)).toEqual(['SMALL'])
    expect(result.deferred[0].item.id).toBe('BIG')
    expect(result.deferred[0].reason).toBe('max_chars')
  })

  test('levels aplica tope por nivel sin reservar cupo', () => {
    const budget = resolveContextBudget({
      max_items: 10,
      levels: { 2: { max_items: 1 }, 3: { max_items: 1 } },
    })
    const result = selectContextItems([
      { id: 'P1', level: 2, content: 'x' },
      { id: 'P2', level: 2, content: 'y' },
      { id: 'C1', level: 3, content: 'z' },
    ], budget)
    expect(result.included.map(item => item.id)).toEqual(['P1', 'C1'])
    expect(result.deferred.map(entry => entry.item.id)).toEqual(['P2'])
    expect(result.deferred[0].reason).toBe('level_max_items')
  })

  test('estimateTokens usa 4 caracteres por token', () => {
    expect(estimateTokens('abcd')).toBe(1)
    expect(estimateTokens('a'.repeat(400))).toBe(100)
  })
})
