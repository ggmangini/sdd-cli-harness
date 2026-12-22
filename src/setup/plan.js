import fsExtra from 'fs-extra'
import { join } from 'path'
import { PLAN_FILE, configDigest } from './observations.js'

const { ensureDir, pathExists, readFile, writeFile } = fsExtra

export const PLAN_VERSION = 2

// Secciones del plan v2 (18.7). `boundary` guarda la propuesta de frontera que
// en v1 vivía en `proposal`.
export function emptySections(boundary = {}) {
  return {
    boundary: boundary ?? {},
    profile: { fields: {} },
    quality: {},
    graphify: {},
    environment: {},
    docs: {},
    capabilities: {},
    impact: {},
    closure: {},
  }
}

export function emptyPlan({ observations, proposal, decisions = {} } = {}) {
  return {
    version: PLAN_VERSION,
    generated_at: new Date().toISOString(),
    observations: observations ?? {},
    sections: emptySections(proposal),
    decisions: decisions ?? {},
    applied_config_sha256: null,
    applied_at: null,
  }
}

// Acceso a la propuesta de frontera dentro del doc (v2: sections.boundary;
// acepta un doc v1 legacy con `proposal`).
export function planBoundary(plan) {
  return plan?.sections?.boundary ?? plan?.proposal ?? {}
}

function normalizeDecisions(raw) {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
}

export async function readPlan(cwd = process.cwd()) {
  const file = join(cwd, PLAN_FILE)
  if (!await pathExists(file)) return null
  let raw
  try {
    raw = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
  } catch (err) {
    throw new Error(`${PLAN_FILE} no es JSON válido: ${err.message}. Revisalo antes de re-correr setup.`)
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${PLAN_FILE} no tiene el formato de plan esperado.`)
  }
  const base = {
    version: PLAN_VERSION,
    generated_at: raw.generated_at ?? null,
    observations: raw.observations ?? {},
    decisions: normalizeDecisions(raw.decisions),
    applied_config_sha256: raw.applied_config_sha256 ?? null,
    applied_at: raw.applied_at ?? null,
  }
  const isV2 = raw.version === 2 || (raw.sections && typeof raw.sections === 'object' && !Array.isArray(raw.sections))
  if (isV2) {
    const rawSections = raw.sections ?? {}
    const sections = emptySections()
    sections.boundary = rawSections.boundary ?? {}
    sections.profile = rawSections.profile ?? { fields: {} }
    sections.quality = rawSections.quality ?? {}
    sections.graphify = rawSections.graphify ?? {}
    sections.environment = rawSections.environment ?? {}
    sections.docs = rawSections.docs ?? {}
    sections.capabilities = rawSections.capabilities ?? {}
    sections.impact = rawSections.impact ?? {}
    sections.closure = rawSections.closure ?? {}
    return { ...base, sections }
  }
  // v1 legacy: `proposal` + `decisions` → `sections.boundary` + `decisions`.
  // Una decisión ya aceptada no se pierde.
  return { ...base, sections: emptySections(raw.proposal ?? {}) }
}

export async function writePlan(cwd, plan) {
  const file = join(cwd, PLAN_FILE)
  await ensureDir(join(file, '..'))
  await writeFile(file, JSON.stringify(plan, null, 2) + '\n', 'utf8')
  return plan
}

// `--check` puede reescribir observaciones/propuesta, pero nunca decisiones.
export function refreshPlan(existing, { observations, proposal }) {
  const base = existing ?? emptyPlan({ observations, proposal })
  return {
    ...base,
    version: PLAN_VERSION,
    generated_at: new Date().toISOString(),
    observations,
    sections: {
      ...emptySections(),
      ...(base.sections ?? {}),
      boundary: proposal ?? planBoundary(base),
    },
    decisions: base.decisions ?? {},
  }
}

export function markApplied(existing, config) {
  return {
    ...existing,
    applied_config_sha256: configDigest(config),
    applied_at: new Date().toISOString(),
  }
}

// ─── Decisiones ─────────────────────────────────────────────────────────────

export function hasAcceptedDecision(decisions, field) {
  const entry = decisions?.[field]
  return Boolean(entry && entry.accepted !== false && entry.value !== undefined)
}

export function setDecision(plan, field, value, { by = 'setup' } = {}) {
  return {
    ...plan,
    decisions: {
      ...(plan.decisions ?? {}),
      [field]: {
        value,
        accepted: true,
        decided_by: by,
        decided_at: new Date().toISOString(),
      },
    },
  }
}

export function clearDecision(plan, field) {
  const decisions = { ...(plan.decisions ?? {}) }
  delete decisions[field]
  return { ...plan, decisions }
}

export function requiredPending(proposal, decisions = {}) {
  return (proposal?.pending_decisions ?? [])
    .filter(item => item.required && !hasAcceptedDecision(decisions, item.field))
}

export function optionalPending(proposal, decisions = {}) {
  return (proposal?.pending_decisions ?? [])
    .filter(item => !item.required && !hasAcceptedDecision(decisions, item.field))
}

// ─── Staleness ──────────────────────────────────────────────────────────────

export function planStaleness(plan, observations, currentConfigHash) {
  if (!plan) return { stale: false, missing: true, reasons: [] }
  const reasons = []
  if (plan.observations?.facts_sha256 !== observations?.facts_sha256) {
    reasons.push('los hechos del repositorio cambiaron desde la última revisión')
  }
  const expected = plan.observations?.config_sha256
  const applied = plan.applied_config_sha256
  if (currentConfigHash && expected && currentConfigHash !== expected && currentConfigHash !== applied) {
    reasons.push('harness.config.json cambió fuera del plan')
  }
  return { stale: reasons.length > 0, missing: false, reasons }
}

export function decisionFields(plan) {
  return Object.entries(plan?.decisions ?? {})
    .filter(([, entry]) => entry && entry.accepted !== false)
    .map(([field, entry]) => ({ field, value: entry.value, by: entry.decided_by ?? 'unknown' }))
}
