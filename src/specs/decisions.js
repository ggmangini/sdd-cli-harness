// Resolución determinista de decisiones. La recuperación por contexto no es
// aplicabilidad: solo `relationship: applies` con estado, vigencia y fuente
// válidos pasa. La prosa no crea obligaciones.

const ACTIVE_STATUSES = new Set(['active', 'approved', 'accepted'])
const KNOWN_STATUSES = new Set([
  'active', 'approved', 'accepted',
  'proposed', 'draft',
  'superseded', 'deprecated', 'rejected', 'expired',
])

function asList(value) {
  if (value === undefined || value === null) return []
  return Array.isArray(value) ? value : [value]
}

function normalizeDateField(value) {
  const text = String(value ?? '').trim()
  return text || null
}

// Migración de decisiones existentes: `valid_until`/`validUntil` pasan a
// `valid_to`; `validFrom` a `valid_from`; status ausente se considera activo
// para no romper matrices legacy.
export function normalizeDecisionRecord(ref = {}) {
  return {
    ...ref,
    id: String(ref.id ?? '').trim(),
    source: String(ref.source ?? '').trim(),
    relationship: String(ref.relationship ?? 'context').trim().toLowerCase(),
    status: String(ref.status ?? 'active').trim().toLowerCase(),
    scope: ref.scope ?? null,
    supersedes: asList(ref.supersedes).map(value => String(value ?? '').trim()).filter(Boolean),
    valid_from: normalizeDateField(ref.valid_from || ref.validFrom),
    valid_to: normalizeDateField(ref.valid_to || ref.validUntil || ref.valid_until),
    applies_when: ref.applies_when ?? ref.appliesWhen ?? [],
  }
}

function parseDate(value) {
  if (!value) return null
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? NaN : ms
}

function appliesWhenMet(value) {
  if (value === undefined || value === null) return true
  if (typeof value === 'boolean') return value
  if (Array.isArray(value)) return value.every(item => item === true)
  if (typeof value === 'object') return Object.values(value).every(item => item === true)
  return false
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// La fuente es válida si declara un id verificable. En `architecture.md` no
// basta un substring: `DA-1` no debe matchear `DA-10`.
function sourceIssue(record, architecture, sources = null) {
  if (!record.source) return 'missing source'
  const base = record.source.split('#')[0].trim()
  let text = null
  let verified = false
  if (sources && Object.prototype.hasOwnProperty.call(sources, base)) {
    text = sources[base]
    verified = true
    if (text === null || text === undefined) return 'source file not found'
  } else if (architecture && /(^|\/)architecture\.md(?:#.*)?$/i.test(record.source)) {
    text = architecture
    verified = true
  }
  if (!verified) return null
  const re = new RegExp(`(^|[^A-Za-z0-9_-])${escapeRegex(record.id)}([^A-Za-z0-9_-]|$)`)
  return re.test(String(text)) ? null : `decision not found in source ${base}`
}

// Alcance explícito. `global|project|ticket` aplican siempre; `ticket:<id>` y
// `file:<path>` solo si coinciden. Un scope desconocido no bloquea (legacy).
function scopeIssue(record, { ticketId = null, files = null } = {}) {
  for (const raw of asList(record.scope)) {
    const scope = String(raw ?? '').trim()
    if (!scope) continue
    if (/^(?:global|project|ticket|architecture|arch)$/i.test(scope)) continue
    const ticketScope = /^ticket:(.+)$/i.exec(scope)
    if (ticketScope) {
      if (!ticketId || ticketScope[1].toLowerCase() !== String(ticketId).toLowerCase()) {
        return `scope ticket:${ticketScope[1]} does not match`
      }
      continue
    }
    const fileScope = /^file:(.+)$/i.exec(scope)
    if (fileScope) {
      const wanted = fileScope[1].replace(/\\/g, '/')
      const list = asList(files).map(file => String(file ?? '').replace(/\\/g, '/'))
      if (!list.includes(wanted)) return `scope file:${wanted} is not in the ticket`
      continue
    }
  }
  return null
}

function dateIssue(record, now) {
  if (record.valid_from) {
    const from = parseDate(record.valid_from)
    if (Number.isNaN(from)) return { reason: `invalid valid_from ${record.valid_from}`, invalid: true }
    if (from > now) return { reason: `not valid yet (valid_from ${record.valid_from})` }
  }
  if (record.valid_to) {
    const to = parseDate(record.valid_to)
    if (Number.isNaN(to)) return { reason: `invalid valid_to ${record.valid_to}`, invalid: true }
    if (to <= now) return { reason: `expired (valid_to ${record.valid_to})` }
  }
  return null
}

function reasonFor(record, { now, architecture, sources, ticketId, files }) {
  if (record.relationship !== 'applies') return 'relationship is not applies'
  if (!record.id) return 'missing id'
  if (!record.source) return 'missing source'
  if (!KNOWN_STATUSES.has(record.status)) return `unknown status ${record.status}`
  if (!ACTIVE_STATUSES.has(record.status)) return `status ${record.status}`
  const source = sourceIssue(record, architecture, sources)
  if (source) return source
  const scope = scopeIssue(record, { ticketId, files })
  if (scope) return scope
  const date = dateIssue(record, now)
  if (date) return date.reason
  if (!appliesWhenMet(record.applies_when)) return 'precondition not met'
  return null
}

function invalidReason(reason) {
  return reason.startsWith('invalid valid_') ||
    reason.startsWith('unknown status') ||
    reason === 'missing source' ||
    reason === 'source file not found' ||
    reason.startsWith('decision not found in source')
}

export function resolveApplicableDecisions(refs = [], {
  now = Date.now(),
  architecture = '',
  sources = null,
  ticketId = null,
  files = null,
} = {}) {
  const records = (refs ?? []).filter(ref => ref && typeof ref === 'object')
    .map(normalizeDecisionRecord)

  const seen = new Set()
  const evaluated = []
  for (const record of records) {
    if (!record.id || seen.has(record.id)) continue
    seen.add(record.id)
    evaluated.push({
      record,
      reason: reasonFor(record, { now, architecture, sources, ticketId, files }),
    })
  }

  // Solo una decisión que ya es aplicable puede superseder a otra. Una NEW
  // vencida o proposed no debe apagar una OLD activa.
  const supersededBy = new Map()
  for (const { record, reason } of evaluated) {
    if (reason) continue
    for (const id of record.supersedes) {
      if (id && id !== record.id) supersededBy.set(id, record.id)
    }
  }

  const applicable = []
  const ignored = []
  const invalid = []
  for (const { record, reason } of evaluated) {
    if (reason) {
      ignored.push({ id: record.id, reason })
      if (invalidReason(reason)) invalid.push({ id: record.id, reason })
      continue
    }
    if (supersededBy.has(record.id)) {
      ignored.push({ id: record.id, reason: `superseded by ${supersededBy.get(record.id)}` })
      continue
    }
    applicable.push(record)
  }

  return { applicable, ignored, invalid }
}

export function formatDecisionRefs(decisions = []) {
  return decisions.map(decision => {
    const status = decision.status && decision.status !== 'active' ? `, status: ${decision.status}` : ''
    return `- ${decision.id} (source: ${decision.source}${status})`
  })
}
