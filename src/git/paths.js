// Clasificación de paths para evidencia de cierre. Un commit de bookkeeping
// (progress/, estado local, tooling generado) no prueba que el entregable haya
// llegado a la base. El predicado es genérico: no conoce tipos de ticket ni
// rutas del proyecto.
const BOOKKEEPING_FILES = new Set([
  'feature_list.json',
  'CHECKPOINTS.md',
  'AGENTS.md',
  'CLAUDE.md',
  'harness-stash-state.json',
])

const BOOKKEEPING_DIRS = [
  '.harness/',
  '.claude/',
  '.opencode/',
]

export function normalizeEvidencePath(path) {
  return String(path ?? '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .trim()
}

export function isBookkeepingPath(path) {
  const norm = normalizeEvidencePath(path)
  if (!norm) return true
  if (norm.startsWith('progress/')) return true
  if (BOOKKEEPING_FILES.has(norm)) return true
  return BOOKKEEPING_DIRS.some(dir => norm.startsWith(dir))
}
