import { readTicketState, hashText } from '../state/ticketState.js'
import { readDefects, openDefects } from '../state/defects.js'
import { evaluateCoreReview } from './coreReview.js'
import { evaluateDocReview } from './docReview.js'
import { evaluateLessons } from './lessonsGate.js'

const BLOCKING_DEFECTS = new Set([
  'instrument_suspect', 'check_defect', 'product_failed', 'artifact_invalid',
])

export function contractModes(harness = {}) {
  return {
    core: harness?.core?.review ?? 'warn',
    doc: harness?.project?.doc_review ?? 'warn',
  }
}

export async function evaluateContracts(featureId, cwd = process.cwd(), {
  gate = 'docs',
  harness = {},
  final = false,
} = {}) {
  const modes = contractModes(harness)
  const core = await evaluateCoreReview(featureId, {
    gate, mode: modes.core, final, cwd,
  })
  const doc = await evaluateDocReview(featureId, {
    gate, mode: modes.doc, final, cwd, harness,
  })
  const lessons = final
    ? await evaluateLessons(featureId, cwd, { harness })
    : { required: false, errors: [], warnings: [] }

  const errors = [...core.errors, ...doc.errors, ...(lessons.errors ?? [])]
  const warnings = [...core.warnings, ...doc.warnings, ...(lessons.warnings ?? [])]
  const corePending = gate === 'docs' && !final
    ? core.pending
    : core.pending
  const docPending = gate === 'docs' && !final
    ? doc.errors.length > 0
    : doc.pending

  return {
    modes,
    core,
    doc,
    lessons,
    errors,
    warnings,
    pending: {
      core: modes.core === 'required' ? corePending : false,
      doc: modes.doc === 'required' ? docPending : false,
    },
  }
}

// Traduce el estado pendiente de evaluateContracts a bloqueos accionables para
// el checkpoint (causa real, paths/owner/acción y opciones; no siempre
// "core_review" cuando el bloqueo es documental).
export function pendingContractBlockers(result = {}) {
  const blockers = []
  if (result?.pending?.doc) {
    const impacts = (result.doc?.review?.impacts ?? []).filter(item => item?.status === 'open')
    const details = []
    for (const impact of impacts) {
      const docs = Array.isArray(impact.docs) ? impact.docs : []
      if (docs.length === 0) {
        details.push({
          role: impact.role ?? null,
          status: impact.status,
          reason: impact.reason ?? 'impacto documental abierto',
        })
      }
      for (const doc of docs) {
        details.push({
          role: impact.role ?? null,
          path: doc?.path ?? null,
          owner: doc?.owner ?? null,
          reason: doc?.reason ?? null,
          evidence: doc?.evidence ?? null,
        })
      }
    }
    if (details.length === 0) {
      for (const error of result.doc?.errors ?? []) details.push({ reason: String(error) })
    }
    blockers.push({
      kind: 'doc_review',
      decision: 'doc_review',
      summary: `doc_review pendiente: ${Math.max(impacts.length, details.length, result.doc?.errors?.length ?? 0)} impacto/error(es) documental(es) abierto(s).`,
      details,
      options: [
        'Corregir el/los doc(s) y registrar la resolución/cierre del impacto',
        'Re-ejecutar Gate 2 cuando doc_review quede complete',
      ],
    })
  }
  if (result?.pending?.core) {
    const conflicts = Array.isArray(result.core?.review?.conflicts)
      ? result.core.review.conflicts
      : []
    const candidates = (Array.isArray(result.core?.review?.candidates)
      ? result.core.review.candidates
      : []).filter(candidate => {
        const status = String(candidate?.status ?? 'proposed')
        const action = String(candidate?.action ?? 'undecided')
        return status === 'proposed' || action === 'undecided'
      })
    const details = []
    for (const conflict of conflicts) {
      details.push({
        capability: conflict?.capability ?? conflict?.id ?? null,
        positions: conflict?.positions ?? null,
        reason: 'conflicto entre roles sobre candidato de core',
      })
    }
    for (const candidate of candidates) {
      details.push({
        capability: candidate?.capability ?? candidate?.id ?? null,
        status: candidate?.status ?? 'proposed',
        action: candidate?.action ?? 'undecided',
        reason: candidate?.reason ?? 'candidato sin decisión final',
      })
    }
    if (details.length === 0) {
      for (const error of result.core?.errors ?? []) details.push({ reason: String(error) })
    }
    blockers.push({
      kind: 'core_review',
      decision: 'core_review',
      summary: `core_review pendiente: ${Math.max(conflicts.length, candidates.length, details.length, result.core?.errors?.length ?? 0)} conflicto/candidato(s) sin resolver.`,
      details,
      options: [
        'Resolver la posición/acción del candidato en el artefacto fuente',
        'Registrar waiver si no aplica',
        'Re-ejecutar el gate',
      ],
    })
  }
  return blockers
}

export function contractReviewDigest(review = {}, kind = 'core') {
  // Solo lo que afecta el veredicto contractual (CLI-05). Metadata como
  // `promotion_decision` (que se decide al mergear), timestamps o ciclos no
  // deben invalidar la evidencia de Gate 2.
  const base = review && typeof review === 'object' ? review : {}
  if (kind === 'core') {
    const candidates = Array.isArray(base.candidates)
      ? [...base.candidates].map(c => ({
          id: c?.id ?? null,
          capability: c?.capability ?? null,
          status: c?.status ?? null,
          action: c?.action ?? null,
          decided_by: c?.decided_by ?? c?.authority ?? null,
          classification: c?.classification ?? null,
          supersedes: Array.isArray(c?.supersedes) ? [...c.supersedes].sort() : [],
        })).sort((a, b) => String(a.id ?? a.capability).localeCompare(String(b.id ?? b.capability)))
      : []
    return {
      status: base.status ?? 'pending',
      candidates,
      conflicts: Array.isArray(base.conflicts) ? base.conflicts.length : 0,
      summary: base.summary ?? null,
    }
  }
  const impacts = Array.isArray(base.impacts)
    ? base.impacts.map(i => ({
        role: i?.role ?? null,
        status: i?.status ?? null,
        gate: i?.gate ?? null,
        docs: Array.isArray(i?.docs)
          ? i.docs.map(d => ({ path: d?.path ?? null, owner: d?.owner ?? null, reason: d?.reason ?? null }))
          : [],
      }))
    : []
  return {
    status: base.status ?? 'pending',
    impacts,
    resolutions: Array.isArray(base.resolutions) ? base.resolutions.length : 0,
  }
}

export async function buildContractsSeal(featureId, cwd = process.cwd(), { harness = {} } = {}) {
  const state = await readTicketState(featureId, cwd).catch(() => null) ?? {}
  const modes = contractModes(harness)
  const defects = await readDefects(featureId, cwd).catch(() => [])
  const hasBlocking = openDefects(defects).some(defect => BLOCKING_DEFECTS.has(defect.kind))
  return {
    core_review: state.core_review?.status ?? 'pending',
    doc_review: state.doc_review?.status ?? 'pending',
    defects: hasBlocking ? 'open' : 'closed',
    core_mode: modes.core,
    doc_mode: modes.doc,
    core_review_hash: hashText(JSON.stringify(contractReviewDigest(state.core_review ?? null, 'core'))),
    doc_review_hash: hashText(JSON.stringify(contractReviewDigest(state.doc_review ?? null, 'doc'))),
    stamped_at: new Date().toISOString(),
  }
}

export async function verifyContractsSeal(featureId, cwd = process.cwd(), { harness = {} } = {}) {
  const state = await readTicketState(featureId, cwd).catch(() => null) ?? {}
  const modes = contractModes(harness)
  const seal = state.gates?.tests?.contracts ?? null
  const errors = []
  const warnings = []

  if (!seal) {
    if (modes.core === 'required' || modes.doc === 'required') {
      errors.push('Gate 2 no dejó el sello de contratos; re-corré: harness approve tests ' + featureId)
    } else {
      warnings.push('Sin sello de contratos de Gate 2 (modo warn).')
    }
    return { ok: errors.length === 0, errors, warnings, seal }
  }

  if (modes.core === 'required' && seal.core_review !== 'complete') {
    errors.push(`core_review no está complete en Gate 2 (${seal.core_review ?? 'sin estado'}).`)
  } else if (modes.core === 'warn' && seal.core_review !== 'complete') {
    warnings.push(`core_review quedó ${seal.core_review ?? 'pendiente'} (modo warn).`)
  }

  if (modes.doc === 'required' && seal.doc_review !== 'complete') {
    errors.push(`doc_review no está complete en Gate 2 (${seal.doc_review ?? 'sin estado'}).`)
  } else if (modes.doc === 'warn' && seal.doc_review !== 'complete') {
    warnings.push(`doc_review quedó ${seal.doc_review ?? 'pendiente'} (modo warn).`)
  }

  const defects = await readDefects(featureId, cwd).catch(() => [])
  const hasBlockingDefects = openDefects(defects).some(defect => BLOCKING_DEFECTS.has(defect.kind))
  if (seal.defects !== 'closed' || hasBlockingDefects) {
    errors.push('Gate 2 no cerró los defectos; re-corré: harness approve tests ' + featureId)
  }

  const coreHash = hashText(JSON.stringify(contractReviewDigest(state.core_review ?? null, 'core')))
  const docHash = hashText(JSON.stringify(contractReviewDigest(state.doc_review ?? null, 'doc')))
  if (seal.core_review_hash && seal.core_review_hash !== coreHash) {
    errors.push('core_review cambió después de Gate 2; re-corré: harness approve tests ' + featureId)
  }
  if (seal.doc_review_hash && seal.doc_review_hash !== docHash) {
    errors.push('doc_review cambió después de Gate 2; re-corré: harness approve tests ' + featureId)
  }

  return { ok: errors.length === 0, errors, warnings, seal }
}
