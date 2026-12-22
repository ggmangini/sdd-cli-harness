import { selectMatrixTests } from './impact.js'

// Retry scoped: de los tests que fallaron, solo los que siguen impactados por
// los archivos cambiados. Si la intersección queda vacía (p. ej. el fix fue en
// un archivo no declarado o el fallo es de un test global), se reintentan
// todos los fallidos: no se oculta un fallo por una lista de impacto vacía.
export function retryNamesForChanged({
  failedNames = [],
  qaMatrix = {},
  changedFiles = null,
  full = false,
} = {}) {
  const failed = [...new Set((failedNames ?? []).filter(Boolean))]
  if (failed.length === 0) return []
  if (full || !Array.isArray(changedFiles) || changedFiles.length === 0) return failed
  const impacted = new Set(
    selectMatrixTests(qaMatrix, { changedFiles, full: false })
      .selected
      .map(test => test?.name)
      .filter(Boolean)
  )
  if (impacted.size === 0) return failed
  const intersection = failed.filter(name => impacted.has(name))
  return intersection.length > 0 ? intersection : failed
}
