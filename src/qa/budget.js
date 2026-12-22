import { readTimeoutSamples } from './timeouts.js'

// ─── Presupuesto de ejecución ────────────────────────────────────────────────
// Un presupuesto no es un timeout: el timeout mata un comando, el presupuesto
// decide si vale la pena arrancarlo y deja constancia explícita cuando no.
//
// Resolución de timeout por check, de mayor a menor prioridad:
//   1. `entry.timeout_ms` / `test.timeout_ms` (declarado por QA/proyecto)
//   2. `qa.execution.timeouts[type]`
//   3. p95 histórico del comando (medido, no inventado)
//   4. `qa.execution.check_budget_ms`
//   5. null (el runner aplica su default; no se inventa un número)
//
// El historial vive en `.harness/timeouts.json` y solo contiene corridas
// terminadas (passed/failed). Un timeout/abort no estima nada.

export const BUDGET_TYPES = ['static', 'live-db', 'live-api', 'live-ui', 'mutating', 'manual']
const WINDOW = 20

function positive(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : null
}

export function resolveExecutionBudget(execution = {}) {
  const timeouts = execution?.timeouts ?? {}
  const perType = {}
  for (const type of BUDGET_TYPES) perType[type] = positive(timeouts[type])
  return {
    gate_ms: positive(execution?.gate_budget_ms),
    block_ms: positive(execution?.block_budget_ms),
    check_ms: positive(execution?.check_budget_ms),
    perType,
    parallel_readonly: execution?.parallel_readonly === true,
    readonly_concurrency: Math.max(1, Math.floor(Number(execution?.readonly_concurrency) || 4)),
    require_timeout_for_live: execution?.require_timeout_for_live === true,
  }
}

export function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b)
  if (sorted.length === 0) return null
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]
}

// p95 de duraciones terminadas. Ignora valores no numéricos y corridas que no
// certifican (timeout/abort). Sin muestras devuelve null: no se inventa.
export function p95Duration(samples = []) {
  const list = (Array.isArray(samples) ? samples : [])
    .map(sample => Number(typeof sample === 'object' && sample !== null ? sample.duration_ms : sample))
    .filter(n => Number.isFinite(n) && n > 0)
    .slice(-WINDOW)
  if (list.length === 0) return null
  return percentile(list, 95)
}

export function estimateCommandDuration(history = {}, command = null) {
  const key = String(command ?? '').trim()
  if (!key || !history || typeof history !== 'object') return null
  return p95Duration(history[key] ?? [])
}

export function resolveCheckTimeout({
  test = {},
  entry = {},
  type = 'static',
  budget = null,
  history = {},
} = {}) {
  const declared = positive(entry?.timeout_ms ?? test?.timeout_ms)
  if (declared) return { timeout_ms: declared, source: 'declared' }

  const byType = positive(budget?.perType?.[type])
  if (byType) return { timeout_ms: byType, source: 'type' }

  const p95 = estimateCommandDuration(history, entry?.command)
  if (p95) {
    // Mismo criterio que el medidor de suites: p95×2 para absorber varianza.
    return { timeout_ms: Math.max(1000, Math.round(p95 * 2)), source: 'p95', sample: p95 }
  }

  const fallback = positive(budget?.check_ms)
  if (fallback) return { timeout_ms: fallback, source: 'check' }

  return { timeout_ms: null, source: 'none' }
}

export function estimateCheckDurationMs({ entry = {}, type = 'static', budget = null, history = {} } = {}) {
  return resolveCheckTimeout({ entry, type, budget, history }).timeout_ms
}

// Agrupa por bloque de ejecución. `mutating` es un bloque propio y siempre
// serial; el resto conserva el orden de primera aparición para que la salida
// sea estable aunque el bloque se ejecute en paralelo.
export function groupIntoBlocks(withCheck = [], { parallel_readonly = false, readonly_concurrency = 1 } = {}) {
  const blocks = []
  const byKey = new Map()
  for (const item of withCheck) {
    const test = item?.test ?? {}
    const entries = item?.entries ?? []
    const mutating = test?.mutates === true || test?.requires_clean === true ||
      entries.some(entry => entry?.mutates === true || entry?.requiresClean === true)
    const exclusive = test?.exclusive === true ||
      entries.some(entry => entry?.exclusive === true)
    const declaredType = String(item?.type ?? test?.type ?? 'static')
    const type = mutating ? 'mutating' : declaredType
    const key = exclusive && !mutating ? `${type}:exclusive` : type
    let block = byKey.get(key)
    if (!block) {
      block = {
        key,
        type,
        mutating,
        exclusive,
        items: [],
        // Un test/check `exclusive` no se solapa con otro: el bloque entero
        // pasa a serial. Sin esto, parallel_readonly violaría el contrato.
        parallel: !mutating && !exclusive && parallel_readonly === true,
        concurrency: (mutating || exclusive) ? 1 : Math.max(1, readonly_concurrency || 1),
      }
      byKey.set(key, block)
      blocks.push(block)
    }
    block.items.push(item)
  }
  return blocks
}

// Ejecuta un pool acotado. No usa timers ni librerías: la concurrencia se
// limita con workers que consumen una cola compartida.
export async function runPool(items = [], worker, concurrency = 1) {
  const queue = [...items]
  const size = Math.max(1, Math.min(Math.floor(concurrency) || 1, queue.length))
  const runners = Array.from({ length: size }, async () => {
    while (queue.length > 0) {
      const item = queue.shift()
      await worker(item)
    }
  })
  await Promise.all(runners)
}

export function createBudgetTracker({ budget = null, now = Date.now } = {}) {
  const resolved = budget ?? resolveExecutionBudget()
  const gateStartedAt = now()
  const blocks = new Map()
  const events = []
  let gateExceeded = false

  function blockState(key) {
    if (!blocks.has(key)) {
      blocks.set(key, { key, started_at: now(), elapsed_ms: 0, exceeded: false })
    }
    return blocks.get(key)
  }

  function gateRemainingMs() {
    if (!resolved.gate_ms) return null
    return resolved.gate_ms - (now() - gateStartedAt)
  }

  function blockRemainingMs(key) {
    if (!resolved.block_ms) return null
    return resolved.block_ms - (now() - blockState(key).started_at)
  }

  function record(scope, reason, extra = {}) {
    const event = { scope, reason, at: new Date(now()).toISOString(), ...extra }
    events.push(event)
    return event
  }

  // Antes de arrancar un check. Si el bloque ya consumió su presupuesto, el
  // check queda `budget_exceeded` y no se ejecuta. El gate es global: una vez
  // agotado, no arranca ningún check más.
  function canRun({ key, type = key, estimateMs = null } = {}) {
    if (gateExceeded) {
      return { allowed: false, scope: 'gate', reason: `gate_budget_exceeded (${resolved.gate_ms} ms)` }
    }
    const gRem = gateRemainingMs()
    if (gRem !== null && gRem <= 0) {
      gateExceeded = true
      const reason = `gate_budget_exceeded (${resolved.gate_ms} ms)`
      record('gate', reason, { remaining_ms: gRem })
      return { allowed: false, scope: 'gate', reason }
    }
    const state = blockState(key)
    const bRem = blockRemainingMs(key)
    if (bRem !== null && bRem <= 0) {
      state.exceeded = true
      const reason = `block_budget_exceeded (${type}, ${resolved.block_ms} ms)`
      record('block', reason, { type, remaining_ms: bRem })
      return { allowed: false, scope: 'block', reason }
    }
    if (estimateMs !== null && gRem !== null && estimateMs > gRem) {
      gateExceeded = true
      const reason = `gate_budget_exceeded (${resolved.gate_ms} ms; estimado ${estimateMs} ms > restante ${Math.max(0, gRem)} ms)`
      record('gate', reason, { estimate_ms: estimateMs, remaining_ms: gRem })
      return { allowed: false, scope: 'gate', reason }
    }
    return { allowed: true }
  }

  function snapshot() {
    return {
      gate_ms: resolved.gate_ms ?? null,
      block_ms: resolved.block_ms ?? null,
      check_ms: resolved.check_ms ?? null,
      elapsed_ms: Math.max(0, now() - gateStartedAt),
      blocks: [...blocks.values()].map(block => ({ ...block })),
      exceeded: events.slice(),
      gate_exceeded: gateExceeded,
    }
  }

  return {
    budget: resolved,
    canRun,
    blockState,
    gateRemainingMs,
    blockRemainingMs,
    snapshot,
    now,
    get gateExceeded() { return gateExceeded },
  }
}

// Historial de duraciones por comando, ya leído de `.harness/timeouts.json`.
// Separado para que los tests puedan inyectarlo sin tocar disco.
export async function readDurationHistory(cwd = process.cwd()) {
  return readTimeoutSamples(cwd).catch(() => ({}))
}
