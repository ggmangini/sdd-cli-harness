import {
  resolveExecutionBudget,
  p95Duration,
  estimateCommandDuration,
  resolveCheckTimeout,
  estimateCheckDurationMs,
  groupIntoBlocks,
  runPool,
  createBudgetTracker,
} from '../../src/qa/budget.js'

describe('presupuesto de ejecución', () => {
  test('normaliza la configuración y no inventa límites', () => {
    const budget = resolveExecutionBudget({
      gate_budget_ms: 10000,
      block_budget_ms: 2000,
      check_budget_ms: 500,
      timeouts: { static: 1000, 'live-api': 3000 },
      parallel_readonly: true,
      readonly_concurrency: 2,
    })
    expect(budget).toMatchObject({
      gate_ms: 10000,
      block_ms: 2000,
      check_ms: 500,
      parallel_readonly: true,
      readonly_concurrency: 2,
    })
    expect(budget.perType.static).toBe(1000)
    expect(budget.perType['live-api']).toBe(3000)
    expect(budget.perType['live-db']).toBeNull()

    const empty = resolveExecutionBudget({})
    expect(empty.gate_ms).toBeNull()
    expect(empty.block_ms).toBeNull()
    expect(empty.check_ms).toBeNull()
    expect(empty.parallel_readonly).toBe(false)
  })

  test('p95 ignora valores inválidos y no inventa sin muestras', () => {
    expect(p95Duration([])).toBeNull()
    expect(p95Duration([0, -1, 'x', null])).toBeNull()
    expect(p95Duration([100, 200, 300, 400, 500])).toBe(500)
    expect(estimateCommandDuration({ 'npm test': [{ duration_ms: 100 }, { duration_ms: 300 }] }, 'npm test')).toBe(300)
    expect(estimateCommandDuration({}, 'npm test')).toBeNull()
  })

  test('prioriza timeout declarado, tipo, p95 y check_budget', () => {
    const budget = resolveExecutionBudget({ timeouts: { 'live-api': 4000 }, check_budget_ms: 700 })
    const history = { 'curl /health': [{ duration_ms: 900 }, { duration_ms: 1200 }] }

    expect(resolveCheckTimeout({
      test: { timeout_ms: 9000 }, entry: {}, type: 'live-api', budget, history,
    })).toMatchObject({ timeout_ms: 9000, source: 'declared' })

    expect(resolveCheckTimeout({
      test: {}, entry: {}, type: 'live-api', budget, history,
    })).toMatchObject({ timeout_ms: 4000, source: 'type' })

    expect(resolveCheckTimeout({
      test: {}, entry: { command: 'curl /health' }, type: 'static', budget, history,
    })).toMatchObject({ timeout_ms: 2400, source: 'p95' })

    expect(resolveCheckTimeout({
      test: {}, entry: { command: 'sin historial' }, type: 'static', budget, history,
    })).toMatchObject({ timeout_ms: 700, source: 'check' })

    expect(resolveCheckTimeout({
      test: {}, entry: { command: 'sin historial' }, type: 'static', budget: resolveExecutionBudget({}), history: {},
    })).toMatchObject({ timeout_ms: null, source: 'none' })
  })

  test('estima la duración de un check desde el historial', () => {
    const history = { 'node -e ok': [{ duration_ms: 100 }, { duration_ms: 400 }] }
    // p95 = 400; se duplica para absorber varianza y se aplica el mínimo de 1 s.
    expect(estimateCheckDurationMs({ entry: { command: 'node -e ok' }, history })).toBe(1000)
  })

  test('agrupa por bloque y separa mutating', () => {
    const blocks = groupIntoBlocks([
      { test: { name: 'A', type: 'static' }, entries: [{ command: 'a' }] },
      { test: { name: 'B', type: 'live-api' }, entries: [{ command: 'b' }] },
      { test: { name: 'C', type: 'static' }, entries: [{ command: 'c' }] },
      { test: { name: 'D', type: 'static', mutates: true }, entries: [{ command: 'd', mutates: true }] },
    ], { parallel_readonly: true, readonly_concurrency: 3 })

    expect(blocks.map(block => block.key)).toEqual(['static', 'live-api', 'mutating'])
    expect(blocks[0].items.map(item => item.test.name)).toEqual(['A', 'C'])
    expect(blocks[0]).toMatchObject({ mutating: false, parallel: true, concurrency: 3 })
    expect(blocks[2]).toMatchObject({ mutating: true, parallel: false, concurrency: 1 })
  })

  test('exclusive fuerza bloque serial aunque parallel_readonly esté activo', () => {
    const blocks = groupIntoBlocks([
      { test: { name: 'A', type: 'static' }, entries: [{ command: 'a' }] },
      { test: { name: 'B', type: 'static', exclusive: true }, entries: [{ command: 'b' }] },
    ], { parallel_readonly: true, readonly_concurrency: 4 })
    const exclusive = blocks.find(block => block.exclusive)
    expect(exclusive).toMatchObject({ parallel: false, concurrency: 1 })
  })

  test('runPool respeta la concurrencia', async () => {
    let active = 0
    let maxActive = 0
    const seen = []
    await runPool([1, 2, 3, 4, 5], async (item) => {
      active++
      maxActive = Math.max(maxActive, active)
      await new Promise(resolve => setTimeout(resolve, 5))
      seen.push(item)
      active--
    }, 2)
    expect(maxActive).toBe(2)
    expect(seen.sort()).toEqual([1, 2, 3, 4, 5])
  })

  test('el tracker corta por bloque y por gate sin mezclar bloques', () => {
    let now = 0
    const tracker = createBudgetTracker({
      budget: resolveExecutionBudget({ gate_budget_ms: 100, block_budget_ms: 50 }),
      now: () => now,
    })

    expect(tracker.canRun({ key: 'static' }).allowed).toBe(true)
    now = 60
    // El bloque static agotó su presupuesto; live-api todavía no empezó.
    expect(tracker.canRun({ key: 'static' }).allowed).toBe(false)
    expect(tracker.canRun({ key: 'live-api' }).allowed).toBe(true)
    now = 101
    expect(tracker.canRun({ key: 'live-api' }).allowed).toBe(false)

    const snapshot = tracker.snapshot()
    expect(snapshot.gate_exceeded).toBe(true)
    expect(snapshot.exceeded.some(event => event.scope === 'block')).toBe(true)
    expect(snapshot.exceeded.some(event => event.scope === 'gate')).toBe(true)
  })

  test('el tracker no arranca un check que no cabe en el gate', () => {
    let now = 0
    const tracker = createBudgetTracker({
      budget: resolveExecutionBudget({ gate_budget_ms: 1000 }),
      now: () => now,
    })
    now = 900
    expect(tracker.canRun({ key: 'static', estimateMs: 500 }).allowed).toBe(false)
    expect(tracker.snapshot().exceeded[0].reason).toContain('restante')
  })
})
