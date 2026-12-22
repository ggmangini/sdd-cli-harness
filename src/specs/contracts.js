// Reconciliación de contratos de discovery con la decisión arquitectónica.
// Discovery declara contratos funcionales; si uno depende de una decisión de
// arquitectura queda `status: "pending"`. El arquitecto registra la resolución
// estructurada en `arch_diff.md` y el generador consume el contrato final.

const ARCH_RESOLUTIONS_RE = /<!--\s*harness:arch-resolutions\s*([\s\S]*?)-->/i
const PENDING_STATUSES = new Set(['pending', 'pending_architecture', 'draft'])

export function isPendingContract(contract) {
  if (!contract || typeof contract !== 'object' || Array.isArray(contract)) return false
  return PENDING_STATUSES.has(String(contract.status ?? '').trim().toLowerCase())
}

export function parseArchResolutions(archDiffText = '') {
  const match = String(archDiffText ?? '').match(ARCH_RESOLUTIONS_RE)
  if (!match) return { found: false, resolutions: [], error: null }
  try {
    const parsed = JSON.parse(match[1].trim())
    const resolutions = Array.isArray(parsed) ? parsed : (parsed?.contracts ?? [])
    if (!Array.isArray(resolutions)) {
      return { found: true, resolutions: [], error: 'harness:arch-resolutions debe declarar contracts[]' }
    }
    return { found: true, resolutions, error: null }
  } catch (err) {
    return { found: true, resolutions: [], error: `harness:arch-resolutions inválido: ${err.message}` }
  }
}

function normalizedId(value) {
  return String(value ?? '').trim()
}

export function reconcileContracts(discoveryJson = {}, archDiffText = '') {
  const original = Array.isArray(discoveryJson?.contracts) ? discoveryJson.contracts : []
  const contracts = original.map(item => (item && typeof item === 'object' && !Array.isArray(item) ? { ...item } : item))
  const parsed = parseArchResolutions(archDiffText)
  const errors = []
  if (parsed.error) errors.push(parsed.error)

  const byId = new Map()
  for (const contract of contracts) {
    if (!contract || typeof contract !== 'object' || Array.isArray(contract)) continue
    const id = normalizedId(contract.id)
    if (id) byId.set(id, contract)
  }

  for (const [index, resolution] of parsed.resolutions.entries()) {
    if (!resolution || typeof resolution !== 'object' || Array.isArray(resolution)) {
      errors.push(`harness:arch-resolutions contracts[${index}] debe ser un objeto`)
      continue
    }
    const id = normalizedId(resolution.id)
    if (!id) {
      errors.push(`harness:arch-resolutions contracts[${index}] requiere id`)
      continue
    }
    const contract = byId.get(id)
    if (!contract) {
      errors.push(`harness:arch-resolutions: no existe contrato con id "${id}" en discovery.json`)
      continue
    }
    const status = String(resolution.status ?? 'final').trim().toLowerCase()
    if (!['final', 'pending', 'pending_architecture'].includes(status)) {
      errors.push(`harness:arch-resolutions "${id}": status inválido (${resolution.status})`)
      continue
    }
    if (PENDING_STATUSES.has(status)) {
      errors.push(`harness:arch-resolutions "${id}": la resolución debe dejar el contrato en status final`)
      continue
    }
    if (resolution.description !== undefined && !String(resolution.description ?? '').trim()) {
      errors.push(`harness:arch-resolutions "${id}": description vacía`)
      continue
    }
    contract.status = 'final'
    if (resolution.description !== undefined) contract.description = String(resolution.description).trim()
    if (resolution.decision_ref !== undefined) contract.decision_ref = String(resolution.decision_ref).trim()
    if (resolution.evidence !== undefined) {
      const evidence = Array.isArray(resolution.evidence) ? resolution.evidence : [resolution.evidence]
      contract.evidence = evidence.map(item => String(item ?? '').trim()).filter(Boolean)
    }
  }

  const pending = contracts
    .map((contract, index) => ({ contract, index }))
    .filter(({ contract }) => isPendingContract(contract))
    .map(({ contract, index }) => ({
      id: normalizedId(contract?.id) || `contracts[${index}]`,
      name: String(contract?.name ?? contract?.description ?? '').trim(),
      pending_owner: String(contract?.pending_owner ?? '').trim() || null,
    }))

  return {
    contracts,
    pending,
    errors,
    found: parsed.found,
    resolutions: parsed.resolutions,
  }
}

// Handoff persistente/accionable para contratos pendientes. El owner decide:
// arquitecto escribe `harness:arch-resolutions` en arch_diff.md; discovery o
// spec_author actualizan discovery.json (contracts[].status = final).
export function contractReconciliationHandoff({ ticketId, pending = [], archImpact = false } = {}) {
  const defaultOwner = archImpact ? 'arquitecto' : 'discovery'
  const owners = [...new Set(
    pending
      .map(item => String(item?.pending_owner ?? '').trim() || defaultOwner)
      .filter(Boolean)
  )]
  const owner = owners[0] ?? defaultOwner
  const ids = pending.map(item => item?.id).filter(Boolean)
  const isArchitect = owner === 'arquitecto'
  const artifact = isArchitect
    ? `progress/${ticketId}/arch_diff.md`
    : `progress/${ticketId}/discovery.json`
  const lines = [
    `No se generan specs hasta reconciliar los contratos pendientes: ${ids.join(', ') || '(sin ids)'}.`,
    `Owner: ${owner}${owners.length > 1 ? ` (otros: ${owners.slice(1).join(', ')})` : ''}.`,
    '',
  ]
  if (isArchitect) {
    lines.push(
      'Registrá en `progress/' + ticketId + '/arch_diff.md` el bloque estructurado con un ítem por contrato resuelto (mismos ids):',
      '',
      '```html',
      '<!-- harness:arch-resolutions',
      '{ "contracts": [{ "id": "<id>", "status": "final", "description": "<contrato final>", "decision_ref": "<DA o pregunta>", "evidence": ["<fuente>"] }] }',
      '-->',
      '```'
    )
  } else {
    lines.push(
      'Actualizá `progress/' + ticketId + '/discovery.json` dejando cada contrato pendiente en `status: "final"` con su `description` funcional/observable final y evidencia:',
      '',
      '```json',
      '{ "contracts": [{ "id": "<id>", "status": "final", "description": "<contrato final>", "evidence": ["<fuente>"] }] }',
      '```'
    )
  }
  lines.push('', `Luego re-corre: harness start ${ticketId}`)
  return { owner, owners, artifact, ids, instructions: lines.join('\n') }
}
