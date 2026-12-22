// ─── Propuesta de work item arquitectural ─────────────────────────────────────
// El arquitecto deja un bloque machine-readable DENTRO de arch_diff.md. El
// humano decide create/harness_ready con el menú del leader; el CLI valida y
// ejecuta. Sin bloque → solo comentario en el ticket padre.

export const ARCH_WORK_ITEM_RE = /<!--\s*harness:arch-work-item\s*([\s\S]*?)-->/i

export function parseArchWorkItem(diff = '') {
  const match = String(diff ?? '').match(ARCH_WORK_ITEM_RE)
  if (!match) return null
  try {
    const parsed = JSON.parse(match[1].trim())
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch (err) {
    throw new Error(`bloque harness:arch-work-item inválido: ${err.message}`)
  }
}

export function archWorkItemDecisionPending(item) {
  if (!item) return false
  if (item.create === null || item.create === undefined) return true
  if (item.create === true && (item.harness_ready === null || item.harness_ready === undefined)) return true
  return false
}

const REQUIRED_WHEN_CREATE = ['type', 'summary', 'description', 'acceptance', 'related_ticket', 'parent_feature']

export function validateArchWorkItem(item) {
  const errors = []
  if (!item) return errors
  if (item.create !== true) return errors
  for (const field of REQUIRED_WHEN_CREATE) {
    if (!String(item[field] ?? '').trim()) errors.push(`falta ${field}`)
  }
  if (item.harness_ready !== true && item.harness_ready !== false) {
    errors.push('falta harness_ready (true|false)')
  }
  return errors
}

export function archWorkItemLabels(item = {}) {
  const base = Array.isArray(item.labels)
    ? item.labels.map(label => String(label ?? '').trim()).filter(label => label.startsWith('harness:'))
    : []
  const labels = [...new Set(base.filter(label => label !== 'harness:ready'))]
  if (!labels.includes('harness:arch')) labels.push('harness:arch')
  if (item.harness_ready === true) labels.push('harness:ready')
  return [...new Set(labels)]
}

export function archWorkItemDescription(item = {}) {
  const parts = [String(item.description ?? '').trim()]
  if (String(item.acceptance ?? '').trim()) parts.push(`Acceptance: ${String(item.acceptance).trim()}`)
  if (String(item.related_ticket ?? '').trim()) parts.push(`Related ticket: ${String(item.related_ticket).trim()}`)
  if (String(item.parent_feature ?? '').trim()) parts.push(`Parent feature: ${String(item.parent_feature).trim()}`)
  return parts.filter(Boolean).join('\n\n')
}
