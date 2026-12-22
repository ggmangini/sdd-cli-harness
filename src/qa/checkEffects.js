// Contrato único de efectos de un check/test de la matriz QA.
// Evita definiciones paralelas entre artifactValidator, matrixChecks y
// acceptanceContract: una sola fuente decide qué es mutante/read-only.

export function hasShellCleanup(value) {
  return Array.isArray(value) ? value.length > 0 : Boolean(String(value ?? '').trim())
}

export function hasMcpCleanup(value) {
  if (!value) return false
  const list = Array.isArray(value) ? value : [value]
  return list.some(item =>
    item && typeof item === 'object' &&
    String(item.server ?? '').trim() && String(item.tool ?? '').trim()
  )
}

export function entryIsMutating(entry = {}) {
  if (!entry || typeof entry !== 'object') return false
  return entry.mutates === true ||
    entry.requires_clean === true ||
    entry.requiresClean === true ||
    entry?.mcp?.mode === 'write' ||
    entry.kind === 'action' ||
    entry.kind === 'setup' ||
    hasShellCleanup(entry.cleanup) ||
    hasMcpCleanup(entry.cleanup_mcp)
}

export function testIsMutating(test = {}, entries = []) {
  if (test?.mutates === true || test?.requires_clean === true ||
    test?.requiresClean === true ||
    hasShellCleanup(test?.cleanup) || hasMcpCleanup(test?.cleanup_mcp)) {
    return true
  }
  return entries.some(entry => entryIsMutating(entry))
}

export function isEffectivelyReadOnly(test = {}, entry = {}) {
  const declared = entry?.readOnly ?? entry?.read_only ?? test?.read_only
  if (declared === false) return false
  if (testIsMutating(test, [entry])) return false
  return true
}
