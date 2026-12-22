import { readRawJson, writeRawJson, backupFile } from './base.js'

const PLAN = '.harness/setup/plan.json'

// Plan de setup v1 → v2: mueve `proposal` a `sections.boundary` y escribe
// `version: 2`. Conserva `decisions` y el resto de secciones existentes.
export const setupPlanV1ToV2 = {
  id: 'setup-plan-v1-to-v2',
  reversible: true,

  async detect(cwd) {
    const raw = await readRawJson(cwd, PLAN)
    if (!raw) return false
    return raw.version !== 2 || !raw.sections
  },

  async plan() {
    return {
      actions: ['mueve proposal → sections.boundary', 'escribe version: 2'],
      warnings: [],
    }
  },

  async apply(cwd) {
    const raw = await readRawJson(cwd, PLAN)
    if (!raw) return { applied: false }
    const backup = await backupFile(cwd, PLAN)
    const existing = raw.sections ?? {}
    const sections = {
      boundary: existing.boundary ?? raw.proposal ?? {},
      profile: existing.profile ?? { fields: {} },
      quality: existing.quality ?? {},
      graphify: existing.graphify ?? {},
      environment: existing.environment ?? {},
      capabilities: existing.capabilities ?? {},
      impact: existing.impact ?? {},
      closure: existing.closure ?? {},
    }
    const next = { ...raw, version: 2, sections }
    delete next.proposal
    await writeRawJson(cwd, PLAN, next)
    return { applied: true, backup }
  },

  async verify(cwd) {
    const raw = await readRawJson(cwd, PLAN)
    return Boolean(raw && raw.version === 2 && raw.sections)
  },
}
