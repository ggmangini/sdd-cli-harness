// Presupuesto del contexto Graphify.
//
// Regla acordada:
//   - 15 %–20 % de la ventana del modelo como máximo para contexto inline.
//   - Si no se conoce la ventana, se asume 250 000 tokens y se aplica la misma
//     fracción.
//   - Lo que no entra completo no se recorta: se difiere a un archivo legible
//     por `Read`. No hay modos "omit" ni "inline".

export const DEFAULT_CONTEXT_WINDOW_TOKENS = 250000
export const DEFAULT_CONTEXT_FRACTION = 0.15
export const MIN_CONTEXT_FRACTION = 0.15
export const MAX_CONTEXT_FRACTION = 0.20
export const DEFAULT_MAX_ITEMS = 12
// Sin umbral absoluto por defecto: el score 1/(1+distancia) depende de la
// métrica de la colección y 0.15 descartaba todos los hits L2 reales (~0.005).
// El presupuesto (max_items/tokens/chars) acota el contexto; un proyecto puede
// fijar min_similarity calibrado a su métrica.
export const DEFAULT_MIN_SIMILARITY = 0
export const DEFAULT_DEFER_DIR = '.harness/graphify'

function positiveInt(value) {
  const n = Number(value)
  return Number.isInteger(n) && n > 0 ? n : null
}

function clampFraction(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return DEFAULT_CONTEXT_FRACTION
  return Math.min(MAX_CONTEXT_FRACTION, Math.max(MIN_CONTEXT_FRACTION, n))
}

function normalizeOrder(order) {
  const values = Array.isArray(order) && order.length > 0 ? order : [2, 3, 4]
  const normalized = values
    .map(value => Number(value))
    .filter(value => Number.isInteger(value) && value > 0)
  return normalized.length > 0 ? normalized : [2, 3, 4]
}

// Deriva tokens/chars del presupuesto. `max_tokens`/`max_chars` explícitos
// mandan; si no, se calculan con la ventana y la fracción.
export function resolveContextBudget(context = {}) {
  const window = positiveInt(context.context_window_tokens) ?? DEFAULT_CONTEXT_WINDOW_TOKENS
  const fraction = clampFraction(context.max_context_fraction)
  const maxTokens = positiveInt(context.max_tokens) ?? Math.floor(window * fraction)
  const maxChars = positiveInt(context.max_chars) ?? maxTokens * 4
  const maxItems = positiveInt(context.max_items) ?? DEFAULT_MAX_ITEMS
  const rawMin = Number(context.min_similarity)
  const minSimilarity = Number.isFinite(rawMin)
    ? Math.min(1, Math.max(0, rawMin))
    : DEFAULT_MIN_SIMILARITY
  const order = normalizeOrder(context.order)
  const levels = context.levels && typeof context.levels === 'object' ? context.levels : {}
  const deferDir = String(context.defer_dir ?? DEFAULT_DEFER_DIR).trim() || DEFAULT_DEFER_DIR
  return {
    context_window_tokens: window,
    max_context_fraction: fraction,
    max_tokens: maxTokens,
    max_chars: maxChars,
    max_items: maxItems,
    min_similarity: minSimilarity,
    order,
    levels,
    defer_dir: deferDir,
  }
}

export function estimateTokens(text) {
  return Math.ceil(String(text ?? '').length / 4)
}

export function filterByRelevance(items = [], budget = {}) {
  const min = Number.isFinite(Number(budget.min_similarity)) ? Number(budget.min_similarity) : 0
  // Un ítem sin score no evade el filtro por tener score no finito: si no hay
  // score, no puede evaluarse y se descarta (y queda registrado por el caller).
  return items.filter(item => {
    const score = Number(item?.score)
    if (!Number.isFinite(score)) return false
    return min <= 0 || score >= min
  })
}

function levelLimit(levels, level) {
  const entry = levels?.[level] ?? levels?.[String(level)]
  return positiveInt(entry?.max_items)
}

// Selecciona ítems lógicos completos. Nunca corta contenido: lo que no entra
// se devuelve en `deferred` con su motivo.
export function selectContextItems(items = [], budget) {
  const included = []
  const deferred = []
  const perLevel = new Map()
  let chars = 0
  let tokens = 0

  const ordered = [...items].sort((a, b) => {
    const ai = budget.order.indexOf(Number(a.level))
    const bi = budget.order.indexOf(Number(b.level))
    return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi)
  })

  for (const item of ordered) {
    const content = String(item.content ?? '')
    const size = content.length
    const itemTokens = estimateTokens(content)
    const level = Number(item.level)
    const countAtLevel = perLevel.get(level) ?? 0
    const limitAtLevel = levelLimit(budget.levels, level)

    if (limitAtLevel && countAtLevel >= limitAtLevel) {
      deferred.push({ item, reason: 'level_max_items' })
      continue
    }
    if (included.length >= budget.max_items) {
      deferred.push({ item, reason: 'max_items' })
      continue
    }
    if (chars + size > budget.max_chars) {
      deferred.push({ item, reason: 'max_chars' })
      continue
    }
    if (tokens + itemTokens > budget.max_tokens) {
      deferred.push({ item, reason: 'max_tokens' })
      continue
    }

    included.push(item)
    perLevel.set(level, countAtLevel + 1)
    chars += size
    tokens += itemTokens
  }

  return {
    included,
    deferred,
    totals: {
      items: included.length,
      chars,
      tokens,
      deferred: deferred.length,
    },
  }
}
