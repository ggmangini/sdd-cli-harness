import { createHash } from 'node:crypto'

// ─── Delta de matriz para la re-aprobación ──────────────────────────────────
// El contrato sigue siendo re-aprobar la matriz completa. El delta es solo
// informativo: muestra qué cambió para que el humano no apruebe a ciegas.

function stable(value) {
  if (Array.isArray(value)) return value.map(stable)
  if (value && typeof value === 'object') {
    return Object.keys(value).sort().reduce((out, key) => {
      out[key] = stable(value[key])
      return out
    }, {})
  }
  return value
}

// v2: `description`/notas son anotaciones humanas y no cambian el contrato de
// aprobación/review. v1 legacy incluía description para compatibilidad.
export const MATRIX_CONTRACT_VERSION = 2

function canonicalTest(test, category, { legacy = false } = {}) {
  const out = {
    category,
    name: String(test?.name ?? ''),
    steps: String(test?.steps ?? ''),
    expected: String(test?.expected ?? ''),
    result: String(test?.result ?? ''),
    result_kind: String(test?.result_kind ?? ''),
    result_threshold: String(test?.result_threshold ?? ''),
    granularity: [...(test?.granularity ?? [])].map(String).sort(),
    artifact: String(test?.artifact ?? ''),
    covers: (Array.isArray(test?.covers)
      ? test.covers
      : String(test?.covers ?? '').split(/[,\s]+/)).map(String).filter(Boolean).sort(),
    ui: test?.ui === true,
    check: String(test?.check ?? ''),
    checks: (Array.isArray(test?.checks) ? test.checks : [])
      .map(entry => typeof entry === 'string' ? entry.trim() : String(entry?.command ?? '').trim())
      .filter(Boolean)
      .sort(),
  }
  if (legacy) out.description = String(test?.description ?? '')
  return out
}

function keyOf(category, test) {
  return `${category}:${String(test?.name ?? '')}`
}

function canonicalCriteria(test, category, { legacy = false } = {}) {
  const out = {
    category,
    name: String(test?.name ?? ''),
    expected: String(test?.expected ?? ''),
    result: String(test?.result ?? ''),
    result_kind: String(test?.result_kind ?? ''),
    result_threshold: String(test?.result_threshold ?? ''),
    covers: (Array.isArray(test?.covers) ? test.covers : String(test?.covers ?? '').split(/[,\s]+/))
      .map(String).filter(Boolean).sort(),
    artifact: String(test?.artifact ?? ''),
    basis: String(test?.basis ?? ''),
    type: String(test?.type ?? ''),
    static_reason: String(test?.static_reason ?? ''),
    source: Array.isArray(test?.source)
      ? test.source.map(String).sort()
      : String(test?.source ?? ''),
    ui: test?.ui === true,
    granularity: [...(test?.granularity ?? [])].map(String).sort(),
    scope: String(test?.scope ?? 'ticket'),
    kind: String(test?.kind ?? 'invariant'),
  }
  if (legacy) out.description = String(test?.description ?? '')
  return out
}

function canonicalExecution(test) {
  return {
    check: String(test?.check ?? ''),
    checks: (Array.isArray(test?.checks) ? test.checks : [])
      .map(entry => typeof entry === 'string'
        ? entry.trim()
        : {
            command: String(entry?.command ?? '').trim(),
            kind: entry?.kind ?? null,
            timeout_ms: entry?.timeout_ms ?? null,
            cleanup: entry?.cleanup ?? null,
            mutates: entry?.mutates === true,
            requires_clean: entry?.requires_clean === true,
            exclusive: entry?.exclusive === true,
          })
      .filter(Boolean),
    precondition: test?.precondition ?? null,
    cleanup: test?.cleanup ?? null,
    mutates: test?.mutates === true,
    requires_clean: test?.requires_clean === true,
    exclusive: test?.exclusive === true,
    inputs: test?.inputs ?? null,
    timeout_ms: test?.timeout_ms ?? null,
  }
}

function hashPair(qaMatrix, canonical, options = {}) {
  const entries = [
    ...(qaMatrix?.automated_tests ?? []).map(test => ({ test, category: 'automated' })),
    ...(qaMatrix?.manual_tests ?? []).map(test => ({ test, category: 'manual' })),
  ]
  return entries
    .map(({ test, category }) => `${category}:${String(test?.name ?? '')}:${createHash('sha256')
      .update(JSON.stringify(stable(canonical(test, category, options))))
      .digest('hex')}`)
    .sort()
    .join('|')
}

export function matrixCriteriaHash(qaMatrix = {}, { legacy = false } = {}) {
  return createHash('sha256').update(hashPair(qaMatrix, canonicalCriteria, { legacy })).digest('hex')
}

export function matrixExecutionHash(qaMatrix = {}) {
  return createHash('sha256')
    .update(hashPair(qaMatrix, (test) => canonicalExecution(test)))
    .digest('hex')
}

export function matrixTestHashes(qaMatrix = {}, { legacy = false } = {}) {
  const entries = [
    ...(qaMatrix.automated_tests ?? []).map(test => ({ test, category: 'automated' })),
    ...(qaMatrix.manual_tests ?? []).map(test => ({ test, category: 'manual' })),
  ]
  return Object.fromEntries(entries.map(({ test, category }) => [
    keyOf(category, test),
    createHash('sha256')
      .update(JSON.stringify(stable(canonicalTest(test, category, { legacy }))))
      .digest('hex')
      .slice(0, 16),
  ]))
}

export function matrixDelta(previousHashes = {}, qaMatrix = {}) {
  const current = matrixTestHashes(qaMatrix)
  const before = previousHashes ?? {}
  const added = Object.keys(current).filter(key => !(key in before))
  const removed = Object.keys(before).filter(key => !(key in current))
  const changed = Object.keys(current).filter(key => key in before && before[key] !== current[key])
  return { added, removed, changed, total: Object.keys(current).length }
}

export function formatMatrixDelta(delta = {}) {
  const parts = []
  if (delta.added?.length) parts.push(`${delta.added.length} nuevo(s)`)
  if (delta.removed?.length) parts.push(`${delta.removed.length} retirado(s)`)
  if (delta.changed?.length) parts.push(`${delta.changed.length} modificado(s)`)
  return parts.length ? parts.join(' · ') : 'sin cambios por test'
}

// Verificación de integridad de una aprobación con hashes por test. El sello
// (hash de la matriz completa) ya cubre el conjunto; esto detecta un sidecar
// manipulado o una aprobación vieja a la que le falta un test. Si la aprobación
// no tiene `tests` (legacy), no se inventa nada: la decisión queda en el sello.
export function approvalIntegrityIssues(approval = {}, qaMatrix = {}) {
  const approved = approval?.tests
  if (!approved || typeof approved !== 'object' || Array.isArray(approved)) return []
  const compare = (current) => {
    const issues = []
    for (const [key, hash] of Object.entries(current)) {
      if (!(key in approved)) issues.push(`sin aprobación: ${key}`)
      else if (approved[key] !== hash) issues.push(`modificado sin aprobación: ${key}`)
    }
    for (const key of Object.keys(approved)) {
      if (!(key in current)) issues.push(`retirado sin confirmar: ${key}`)
    }
    return issues
  }
  const current = matrixTestHashes(qaMatrix)
  const issues = compare(current)
  if (issues.length === 0) return []
  // Aprobaciones v1 (sin hash_version) pueden venir con hashes legacy que
  // incluían description. Probar ambos antes de declarar cambios.
  if (approval?.hash_version !== MATRIX_CONTRACT_VERSION) {
    const legacy = compare(matrixTestHashes(qaMatrix, { legacy: true }))
    if (legacy.length === 0) return []
  }
  return issues
}
