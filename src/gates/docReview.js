import fsExtra from 'fs-extra'
import { join } from 'path'
import { readOutput } from '../state/progress.js'
import { readTicketState, updateTicketState } from '../state/ticketState.js'
import { mergeDocContracts, validateDocImpact } from '../scaffold/docContracts.js'

const { readFile } = fsExtra
const DOC_BLOCK_RE = /<!--\s*harness:doc-impact\s*([\s\S]*?)-->/i

function docPathFromFinding(finding = {}) {
  const text = `${finding.evidence ?? ''}\n${finding.action ?? ''}\n${finding.description ?? ''}`
  const match = text.match(/\bdocs\/[A-Za-z0-9._@%+\-/]+\.(?:md|mdx)\b/i)
  return match?.[0] ?? 'docs'
}

export function parseDocImpactBlock(text) {
  const match = String(text ?? '').match(DOC_BLOCK_RE)
  if (!match) return { found: false, impacts: [], error: null }
  try {
    const parsed = JSON.parse(match[1].trim())
    const impacts = Array.isArray(parsed) ? parsed : (parsed?.impacts ?? [])
    return { found: true, impacts: Array.isArray(impacts) ? impacts : [], error: null }
  } catch (err) {
    return { found: true, impacts: [], error: `harness:doc-impact inválido: ${err.message}` }
  }
}

export function docFindingKey(finding = {}) {
  const path = docPathFromFinding(finding)
  const description = String(finding.description ?? finding.action ?? '').trim()
  const evidence = String(finding.evidence ?? '').trim()
  return `${path}\u0000${description}\u0000${evidence}`
}

function isFindingResolved(finding, resolutions = []) {
  if (finding?.resolved === true) return true
  if (finding?.resolution?.status === 'resolved') return true
  const id = String(finding?.id ?? '').trim()
  const key = docFindingKey(finding)
  return (resolutions ?? []).some(entry =>
    entry && ((id && String(entry.finding_id ?? '') === id) || String(entry.key ?? '') === key)
  )
}

export async function collectDocImpact(featureId, cwd = process.cwd(), { resolutions = [] } = {}) {
  const impacts = []
  const errors = []

  const discovery = await readOutput('discovery', featureId, cwd).catch(() => null)
  if (discovery?.doc_impact) impacts.push({ role: 'discovery', doc_impact: discovery.doc_impact })

  const impl = await readOutput('programador', featureId, cwd).catch(() => null)
    ?? await readOutput('implementer', featureId, cwd).catch(() => null)
  if (impl?.doc_impact) impacts.push({ role: 'programador', doc_impact: impl.doc_impact })

  const qa = await readOutput('qa', featureId, cwd).catch(() => null)
  if (qa?.doc_impact) impacts.push({ role: 'qa', doc_impact: qa.doc_impact })

  const review = await readOutput('reviewer', featureId, cwd).catch(() => null)
  const docFindings = (review?.findings ?? []).filter(finding =>
    finding && typeof finding === 'object' && finding.object === 'docs' &&
    finding.material !== false && finding.hygiene !== true &&
    String(finding.impact ?? '').trim() !== 'informational' &&
    !isFindingResolved(finding, resolutions)
  )
  if (docFindings.length > 0) {
    impacts.push({
      role: 'reviewer',
      doc_impact: {
        status: 'open',
        docs: docFindings.map(finding => ({
          path: docPathFromFinding(finding),
          reason: finding.description ?? finding.action ?? 'finding de documentación',
          evidence: finding.evidence,
        })),
      },
    })
  }

  const archDiff = await readFile(join(cwd, 'progress', featureId, 'arch_diff.md'), 'utf8').catch(() => '')
  const block = parseDocImpactBlock(archDiff)
  if (block.error) errors.push(block.error)
  for (const impact of block.impacts) {
    impacts.push({ role: impact.role ?? 'arquitecto', doc_impact: impact.doc_impact ?? impact })
  }

  return { impacts, errors }
}

function reviewStatus(impacts, errors) {
  if (errors.length > 0) return 'pending'
  const hasOpen = impacts.some(impact => impact?.status === 'open')
  return hasOpen ? 'pending' : 'complete'
}

export async function consolidateDocReview(featureId, { gate = 'docs' } = {}, cwd = process.cwd(), harness = {}) {
  const state = await readTicketState(featureId, cwd).catch(() => null) ?? {}
  const previous = state.doc_review ?? {}
  const collected = await collectDocImpact(featureId, cwd, {
    resolutions: Array.isArray(previous.resolutions) ? previous.resolutions : [],
  })
  const contracts = mergeDocContracts(harness?.project?.doc_contracts ?? {})
  const maintenance = harness?.project?.doc_maintenance ?? {}

  const validated = []
  const errors = [...collected.errors]
  const warnings = []
  for (const impact of collected.impacts) {
    const result = validateDocImpact(impact.doc_impact, {
      role: impact.role,
      contracts,
      maintenance,
    })
    errors.push(...result.errors)
    warnings.push(...result.warnings)
    validated.push({ gate, role: impact.role, ...impact.doc_impact })
  }

  const status = reviewStatus(validated, errors)
  // Reconciliación por estado vigente: `impacts` refleja solo los artefactos y
  // findings actuales. Un impacto open viejo no debe sobrevivir si su fuente ya
  // se actualizó/desapareció; las resoluciones históricas se conservan aparte.
  const review = {
    ...previous,
    status,
    updated_at: new Date().toISOString(),
    resolutions: Array.isArray(previous.resolutions) ? previous.resolutions : [],
    impacts: validated,
  }
  await updateTicketState(featureId, { doc_review: review }, cwd).catch(() => {})
  return { review, errors, warnings }
}

// Resuelve un finding documental con evidencia registrada, sin editar
// review.json ni reclasificarlo a otro object.
export async function resolveDocFinding(featureId, findingId, {
  evidence = null,
  by = 'human',
} = {}, cwd = process.cwd()) {
  const reviewPath = join(cwd, 'progress', featureId, 'review.json')
  const raw = await readFile(reviewPath, 'utf8').catch(() => null)
  if (!raw) throw new Error(`No existe progress/${featureId}/review.json`)
  let review
  try { review = JSON.parse(raw.replace(/^\uFEFF/, '')) } catch {
    throw new Error(`progress/${featureId}/review.json ilegible`)
  }
  const findings = Array.isArray(review.findings) ? review.findings : []
  const target = findings.find(finding =>
    String(finding?.id ?? '') === String(findingId) ||
    docFindingKey(finding) === String(findingId)
  )
  if (!target) throw new Error(`Finding no encontrado: ${findingId}`)
  if (target.object !== 'docs') throw new Error(`El finding ${findingId} no es object=docs`)
  const evidenceText = String(evidence ?? '').trim()
  if (!evidenceText) throw new Error('La resolución requiere --evidence')
  const state = await readTicketState(featureId, cwd).catch(() => null) ?? {}
  const previous = state.doc_review ?? {}
  const resolutions = Array.isArray(previous.resolutions) ? [...previous.resolutions] : []
  const key = docFindingKey(target)
  if (!resolutions.some(entry => String(entry.key ?? '') === key)) {
    resolutions.push({
      finding_id: target.id ?? null,
      key,
      path: docPathFromFinding(target),
      evidence: evidenceText,
      resolved_by: String(by ?? 'human'),
      resolved_at: new Date().toISOString(),
    })
  }
  await updateTicketState(featureId, {
    doc_review: { ...previous, resolutions },
  }, cwd)
  return { finding: target, resolutions: resolutions.length }
}

export async function evaluateDocReview(featureId, {
  gate = 'docs',
  mode = 'warn',
  final = false,
  cwd = process.cwd(),
  harness = {},
} = {}) {
  if (mode === 'off') return { errors: [], warnings: [], pending: false, review: null }

  const { review, errors, warnings } = await consolidateDocReview(featureId, { gate }, cwd, harness)
  const pending = review.status !== 'complete'
  const resultErrors = [...errors]
  if (final && pending) {
    resultErrors.push('doc_review: quedó pendiente al cierre de Gate 2.')
  }
  return { errors: resultErrors, warnings, pending, review }
}
