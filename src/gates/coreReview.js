import fsExtra from 'fs-extra'
import { join } from 'path'
import { readOutput } from '../state/progress.js'
import { readTicketState, updateTicketState, validateCoreReview } from '../state/ticketState.js'

const { readFile } = fsExtra

const CORE_BLOCK_RE = /<!--\s*harness:core-review\s*([\s\S]*?)-->/i

function slug(value) {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export function parseCoreReviewBlock(archDiffText) {
  const match = String(archDiffText ?? '').match(CORE_BLOCK_RE)
  if (!match) return { found: false, candidates: [], error: null }
  try {
    const parsed = JSON.parse(match[1].trim())
    const candidates = Array.isArray(parsed) ? parsed : (parsed?.candidates ?? [])
    return { found: true, candidates: Array.isArray(candidates) ? candidates : [], error: null }
  } catch (err) {
    return { found: true, candidates: [], error: `harness:core-review inválido: ${err.message}` }
  }
}

export function normalizeCoreCandidate(candidate, origin = null) {
  if (!candidate || typeof candidate !== 'object') return null
  const capability = String(candidate.capability ?? '').trim()
  if (!capability) return null
  return {
    ...candidate,
    id: String(candidate.id ?? slug(capability)).trim() || slug(capability),
    capability,
    origin: candidate.origin ?? origin ?? null,
    status: candidate.status ?? 'proposed',
    action: candidate.action ?? 'undecided',
    supersedes: Array.isArray(candidate.supersedes) ? candidate.supersedes.map(String) : [],
    evidence: Array.isArray(candidate.evidence) ? candidate.evidence.map(String) : [],
  }
}

function authorityFor(candidate = {}) {
  const decided = String(candidate.decided_by ?? '').trim()
  if (decided) return decided
  switch (candidate.origin) {
    case 'arquitecto': return 'arquitecto'
    case 'programador':
    case 'implementer': return 'programador'
    case 'qa': return 'qa'
    case 'leader': return 'leader'
    default: return null
  }
}

function candidateKey(candidate = {}) {
  return String(candidate.id ?? slug(candidate.capability ?? '')).trim()
}

export async function collectCoreCandidates(featureId, cwd = process.cwd()) {
  const candidates = []
  const errors = []
  const add = (list, origin) => {
    for (const item of Array.isArray(list) ? list : []) {
      const normalized = normalizeCoreCandidate(item, origin)
      if (normalized) candidates.push(normalized)
    }
  }

  const discovery = await readOutput('discovery', featureId, cwd).catch(() => null)
  add(discovery?.core_candidates, 'discovery')

  const impl = await readOutput('programador', featureId, cwd).catch(() => null)
    ?? await readOutput('implementer', featureId, cwd).catch(() => null)
  add(impl?.core_candidates, 'programador')

  const review = await readOutput('reviewer', featureId, cwd).catch(() => null)
  add(review?.core_candidates, 'reviewer')

  const qa = await readOutput('qa', featureId, cwd).catch(() => null)
  add(qa?.core_candidates, 'qa')

  const archDiff = await readFile(join(cwd, 'progress', featureId, 'arch_diff.md'), 'utf8').catch(() => '')
  const block = parseCoreReviewBlock(archDiff)
  if (block.error) errors.push(block.error)
  add(block.candidates, 'arquitecto')

  return { candidates, errors }
}

const CONFIRMABLE_ACTIONS = new Set(['new', 'update', 'retire'])

function normalizedArtifact(candidate = {}) {
  return String(candidate?.artifact ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '')
}

// `confirm` no compite con la acción que confirma: endorsa el artefacto ya
// creado/actualizado por otra autoridad. `no_aplica` sigue siendo una decisión
// distinta y contradictoria con new/update/retire.
function confirmationCompatible(existing, next) {
  const pair = [[existing, next], [next, existing]]
  return pair.some(([confirmer, substantive]) => {
    if (confirmer?.action !== 'confirm') return false
    if (!CONFIRMABLE_ACTIONS.has(substantive?.action)) return false
    const a = normalizedArtifact(confirmer)
    const b = normalizedArtifact(substantive)
    return Boolean(a && b && a === b)
  })
}

function mergeEvidence(...candidates) {
  const out = []
  const seen = new Set()
  for (const candidate of candidates) {
    for (const item of Array.isArray(candidate?.evidence) ? candidate.evidence : []) {
      const text = String(item ?? '').trim()
      if (!text || seen.has(text)) continue
      seen.add(text)
      out.push(text)
    }
  }
  return out
}

function substantiveCandidate(a, b) {
  if (a?.action === 'confirm' && b?.action !== 'confirm') return b
  if (b?.action === 'confirm' && a?.action !== 'confirm') return a
  return b
}

function mergeCandidate(existing, next, conflicts) {
  if (!existing) return next

  const supersedes = next.supersedes ?? []
  if (supersedes.includes(candidateKey(existing)) || supersedes.includes(existing.id)) {
    return next
  }

  const nextAuthority = authorityFor(next)
  const prevAuthority = authorityFor(existing)
  const nextDecides = next.status !== 'proposed' || next.action !== 'undecided'
  const prevDecides = existing.status !== 'proposed' || existing.action !== 'undecided'
  const compatibleConfirm = confirmationCompatible(existing, next)

  // Una propuesta del reviewer/discovery no pisa una decisión vigente.
  if (next.status === 'proposed' && next.action === 'undecided' && prevDecides) {
    return existing
  }
  if (nextDecides && prevDecides && nextAuthority && prevAuthority &&
      nextAuthority !== prevAuthority && next.action !== existing.action &&
      !compatibleConfirm) {
    conflicts.push({
      id: candidateKey(next),
      capability: next.capability,
      positions: [
        {
          role: prevAuthority,
          action: existing.action,
          classification: existing.classification,
          reason: existing.reason,
          evidence: existing.evidence ?? [],
        },
        {
          role: nextAuthority,
          action: next.action,
          classification: next.classification,
          reason: next.reason,
          evidence: next.evidence ?? [],
        },
      ],
      reason: 'autoridades con acciones incompatibles',
      required_decision: 'leader',
    })
    return existing
  }

  if (compatibleConfirm) {
    const base = substantiveCandidate(existing, next)
    return {
      ...base,
      status: base.status === 'proposed' ? 'confirmed' : base.status,
      evidence: mergeEvidence(base, existing, next),
    }
  }

  if (nextDecides && !prevDecides) return next
  if (nextAuthority && prevAuthority && nextAuthority !== prevAuthority && !nextDecides) {
    return existing
  }
  return next
}

export async function consolidateCoreReview(featureId, { gate = 'docs' } = {}, cwd = process.cwd()) {
  const state = await readTicketState(featureId, cwd).catch(() => null) ?? {}
  const previous = state.core_review ?? {}
  const collected = await collectCoreCandidates(featureId, cwd)

  const byKey = new Map()
  for (const item of previous.candidates ?? []) {
    const normalized = normalizeCoreCandidate(item, item?.origin ?? null)
    if (normalized) byKey.set(candidateKey(normalized), normalized)
  }

  const conflicts = []
  const supersededBy = new Map()
  for (const item of collected.candidates) {
    const key = candidateKey(item)
    for (const ref of item.supersedes ?? []) {
      if (ref !== key) supersededBy.set(ref, key)
    }
  }
  const ordered = [...collected.candidates].sort((a, b) => {
    const aSelf = (a.supersedes ?? []).includes(candidateKey(a)) ? 1 : 0
    const bSelf = (b.supersedes ?? []).includes(candidateKey(b)) ? 1 : 0
    return aSelf - bSelf
  })
  for (const item of ordered) {
    const key = candidateKey(item)
    if (supersededBy.has(key)) continue
    const existing = byKey.get(key)
    byKey.set(key, mergeCandidate(existing, item, conflicts))
  }

  const candidates = [...byKey.values()].sort((a, b) =>
    String(a.capability).localeCompare(String(b.capability))
  )
  const pending = candidates.some(candidate =>
    candidate.status === 'proposed' || candidate.action === 'undecided'
  )
  const summary = previous.summary ?? (candidates.length === 0
    ? { classification: 'none', reason: 'sin candidatos de core en este ticket' }
    : undefined)

  const review = {
    ...previous,
    status: conflicts.length > 0 || pending ? 'pending' : 'complete',
    updated_at: new Date().toISOString(),
    candidates,
    conflicts,
    cycles: [
      ...(Array.isArray(previous.cycles) ? previous.cycles : []),
      { gate, at: new Date().toISOString(), candidates: collected.candidates },
    ],
    ...(summary ? { summary } : {}),
  }

  await updateTicketState(featureId, { core_review: review }, cwd).catch(() => {})
  return { review, errors: collected.errors }
}

export async function evaluateCoreReview(featureId, {
  gate = 'docs',
  mode = 'warn',
  final = false,
  cwd = process.cwd(),
} = {}) {
  if (mode === 'off') return { errors: [], warnings: [], pending: false, review: null }

  const { review, errors: collectErrors } = await consolidateCoreReview(featureId, { gate }, cwd)
  const validation = validateCoreReview(review, {
    required: mode === 'required' || final,
    final,
  })
  const errors = [...collectErrors, ...validation.errors]
  const warnings = [...validation.warnings]
  const blockingPending = final
    ? review.status !== 'complete' || (review.conflicts?.length ?? 0) > 0
    : (review.conflicts?.length ?? 0) > 0

  if (final && blockingPending && !errors.some(error => error.includes('core_review'))) {
    errors.push('core_review: quedó pendiente al cierre de Gate 2.')
  }

  return { errors, warnings, pending: blockingPending, review }
}

export { authorityFor, candidateKey }
