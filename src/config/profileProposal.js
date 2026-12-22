import fsExtra from 'fs-extra'
import { join } from 'path'
import { getPath } from './profile.js'
import { configSha256 } from './normalize.js'
import { isKnownField, isSecurityField } from './profileFields.js'

const { pathExists, readFile, readdir } = fsExtra

// Validación de una propuesta de agente (sección 18.6). El agente NO edita
// config: escribe `progress/<ticket>/profile_proposal.json` y el CLI valida:
// - field conocido y schema;
// - base_profile_hash contra el perfil actual (si no coincide → stale);
// - no degradar seguridad (campos security y deny de capabilities);
// - conflicto con un override explícito → pending_decision;
// - risk=high → pending_decision.
//
// Devuelve { stale, fields, pending, conflicts, errors }. `fields` son los
// aplicables; `pending` requieren decisión humana.
export function validateProfileProposal(proposal, { profile = null, config = {} } = {}) {
  const errors = []
  const fields = []
  const pending = []
  const conflicts = []

  if (!proposal || typeof proposal !== 'object') {
    return { stale: false, fields, pending, conflicts, errors: ['propuesta vacía o inválida'] }
  }

  // base_profile_hash: si la propuesta declara uno y no coincide, es stale.
  const currentHash = profile
    ? (profile.shared_sha256 ?? profile.config_sha256 ?? null)
    : null
  if (proposal.base_profile_hash && currentHash && proposal.base_profile_hash !== currentHash) {
    return { stale: true, fields, pending, conflicts, errors: [] }
  }

  for (const entry of proposal.fields ?? []) {
    const field = String(entry?.field ?? '')
    if (!isKnownField(field)) {
      errors.push(`campo desconocido: ${field}`)
      continue
    }
    if (isSecurityField(field)) {
      errors.push(`campo de seguridad no modificable por propuesta: ${field}`)
      continue
    }

    // Conflicto con override explícito en config.
    const configValue = getPath(config, field)
    if (configValue !== undefined && configValue !== null &&
        JSON.stringify(configValue) !== JSON.stringify(entry.value)) {
      conflicts.push({ field, config: configValue, proposal: entry.value })
      pending.push({ field, reason: 'conflicto con override explícito', risk: entry.risk ?? 'medium' })
      continue
    }

    if (entry.risk === 'high') {
      pending.push({ field, reason: 'riesgo alto: requiere decisión humana', risk: 'high' })
      continue
    }

    fields.push({
      field,
      value: entry.value,
      reason: entry.reason ?? null,
      evidence: Array.isArray(entry.evidence) ? entry.evidence : [],
      risk: entry.risk ?? 'low',
    })
  }

  return { stale: false, fields, pending, conflicts, errors }
}

// Huella del perfil usada como `base_profile_hash` (para que el agente la cite).
export function profileHash(profile) {
  return configSha256({
    shared_sha256: profile?.shared_sha256 ?? null,
    entries: profile?.entries ?? {},
  })
}

// Ingesta todas las propuestas de agentes de `progress/<ticket>/profile_proposal.json`
// (sección 18.6). Devuelve lo aplicable y lo pendiente de decisión humana.
export async function ingestProfileProposals(cwd, { profile = null, config = {} } = {}) {
  const fields = []
  const pending = []
  const stale = []
  const errors = []
  let tickets = []
  try {
    tickets = (await readdir(join(cwd, 'progress'), { withFileTypes: true }))
      .filter(e => e.isDirectory()).map(e => e.name)
  } catch { /* sin progress */ }
  for (const ticket of tickets) {
    const file = join(cwd, 'progress', ticket, 'profile_proposal.json')
    if (!await pathExists(file)) continue
    let proposal
    try {
      proposal = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
    } catch (err) {
      errors.push(`${ticket}: JSON inválido (${err.message})`)
      continue
    }
    const result = validateProfileProposal(proposal, { profile, config })
    if (result.stale) { stale.push(ticket); continue }
    for (const f of result.fields) fields.push({ ticket, ...f })
    for (const p of result.pending) pending.push({ ticket, ...p })
    for (const e of result.errors) errors.push(`${ticket}: ${e}`)
  }
  return { fields, pending, stale, errors }
}
