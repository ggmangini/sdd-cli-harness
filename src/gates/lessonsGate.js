import { readOutput } from '../state/progress.js'
import { readDefects } from '../state/defects.js'
import { mergeDocContracts } from '../scaffold/docContracts.js'

// ─── Gate de lecciones medidas (B-15) ────────────────────────────────────────
// Si el proyecto declara un doc de lecciones con owner/trigger y el ticket dejó
// defectos registrados, exige una decisión explícita en `lessons[]` de algún
// output técnico: documentada (con path) o waiver con razón. No hardcodea
// filename: detecta el contrato por path/purpose/updateWhen (lesson/lección).

const LESSON_DOC_RE = /lecci[oó]n|lessons?/i

export function lessonsContracts(harness = {}) {
  const contracts = mergeDocContracts(harness?.project?.doc_contracts ?? {})
  const maintenance = harness?.project?.doc_maintenance ?? {}
  const out = []
  for (const [path, contract] of Object.entries(contracts)) {
    const override = maintenance?.[path] ?? {}
    const owner = String(override.maintainer ?? contract?.maintainer ?? '').trim()
    if (!owner) continue
    const hay = `${path} ${contract?.purpose ?? ''} ${override.updateWhen ?? contract?.updateWhen ?? ''}`
    if (LESSON_DOC_RE.test(hay)) out.push({ path, owner })
  }
  return out
}

export function normalizeLessonDecision(entry = {}) {
  return {
    capability: String(entry?.capability ?? '').trim(),
    statement: String(entry?.statement ?? '').trim(),
    evidence: Array.isArray(entry?.evidence) ? entry.evidence.map(String) : [],
    path: String(entry?.path ?? '').trim(),
    owner: String(entry?.owner ?? '').trim(),
    decision: String(entry?.decision ?? 'proposed'),
    reason: String(entry?.reason ?? '').trim(),
  }
}

export async function collectLessonDecisions(featureId, cwd = process.cwd()) {
  const decisions = []
  for (const role of ['programador', 'implementer', 'qa', 'reviewer']) {
    const output = await readOutput(role, featureId, cwd).catch(() => null)
    if (!output || !Array.isArray(output.lessons)) continue
    for (const raw of output.lessons) {
      decisions.push({ role, ...normalizeLessonDecision(raw) })
    }
  }
  return decisions
}

export function evaluateLessonDecisions({ harness = {}, defects = [], decisions = [] } = {}) {
  const contracts = lessonsContracts(harness)
  const errors = []
  const warnings = []
  if (contracts.length === 0) return { required: false, contracts, errors, warnings }
  const relevantDefects = (defects ?? []).filter(d => d && ['product_failed', 'instrument_suspect', 'check_defect'].includes(d.kind))
  if (relevantDefects.length === 0) return { required: false, contracts, errors, warnings }

  const valid = []
  for (const d of decisions) {
    if (d.decision === 'waiver') {
      if (!d.reason) errors.push('lessons[]: waiver requiere reason explícito')
      else valid.push(d)
      continue
    }
    if (d.decision === 'no_aplica') {
      if (!d.reason) errors.push('lessons[]: no_aplica requiere reason')
      else valid.push(d)
      continue
    }
    if (d.decision === 'documented' || d.decision === 'proposed') {
      if (!d.path) errors.push(`lessons[]: decision=${d.decision} requiere path del doc de lecciones`)
      else if (!contracts.some(c => c.path === d.path)) {
        warnings.push(`lessons[]: path "${d.path}" no coincide con el doc de lecciones declarado (${contracts.map(c => c.path).join(', ')})`)
        valid.push(d)
      } else valid.push(d)
    }
  }
  if (valid.length === 0 && errors.length === 0) {
    errors.push(
      'El proyecto declara doc de lecciones y el ticket dejó defectos registrados: ' +
      `agregá al menos una entrada en \`lessons[]\` (decision documented con path ${contracts.map(c => c.path).join(', ')} o waiver con reason) ` +
      'en impl.json, qa_matrix.json o review.json.'
    )
  }
  return { required: true, contracts, errors, warnings }
}

export async function evaluateLessons(featureId, cwd = process.cwd(), { harness = {} } = {}) {
  const [defects, decisions] = await Promise.all([
    readDefects(featureId, cwd).catch(() => []),
    collectLessonDecisions(featureId, cwd),
  ])
  return evaluateLessonDecisions({ harness, defects, decisions })
}
