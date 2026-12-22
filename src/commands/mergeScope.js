import { readdirSync } from 'fs'
import { join } from 'path'
import {
  classifyPath,
  filterDeclaredPaths,
  isCommitableCategory,
  normalizeProjectPath,
} from '../project/scope.js'

// ─── Scope del auto-commit en `approve merge` ────────────────────────────────
// Sin scoping, el auto-commit del CLI metía en el squash TODOS los archivos
// modificados del working tree — incluyendo spillover de otros tickets,
// node_modules y ruido local (caso real: PRYE9Q2-53 squash con specs de
// 54/55 y node_modules de Playwright). Este módulo centraliza:
//
// 1) `isExcluded`: paths que jamás se commitean (node_modules, index-queue y
//    `.env` secretos; las plantillas `.env.example/.sample/.template` sí se
//    commitean). Se conserva como última defensa, además de la frontera
//    source/no-source del proyecto.
//
// 2) `computeScopedPaths`: la lista de paths que SÍ se commitean para un
//    ticket. Dos fuentes (política commit-total):
//    - `files_modified` declarado en `progress/<T>/impl.json` — lo que el
//      programador dice haber tocado, filtrado por la frontera.
//    - TODA la carpeta `progress/<T>/` (specs, discovery, qa_matrix,
//      playwright, impl, review, state, qa_approval, arch_diff, context,
//      fails, roast...). Se excluyen los drafts (`fails/*.draft.json`).
//
// 3) `partitionDirty`: separa el output de `git status` en `scoped` (a
//    commitear), `excluded` (nunca se commitean) y `unscoped` (warning al
//    humano — el humano decide si los commitea a mano o los descarta).
//
// Puro: recibe los inputs (impl JSON, lista de paths sucios, dirs) y
// retorna las particiones. La integración con `git status` y `git add`
// queda en `approve.js`. Testeable sin repo ni git.

// Plantillas de entorno: no son secretos y deben viajar con el proyecto.
// `.env`, `.env.local` y `.env.production` sí se excluyen.
const ENV_TEMPLATE_RE = /(^|\/)\.env\.(?:example|sample|template)$/i
const ENV_SECRET_RE = /(^|\/)\.env(?:\.[^/]+)?$/i

// Bookkeeping que escribe el CLI y commitea al cerrar. No es "fuera de scope"
// del ticket; se excluye del squash para que lo registre el cierre.
const CLI_BOOKKEEPING_RE = [
  /^CHECKPOINTS\.md$/,
  /^progress\/history\.md$/,
]

export function isCliBookkeeping(path) {
  const norm = String(path ?? '').replace(/\\/g, '/')
  return CLI_BOOKKEEPING_RE.some(re => re.test(norm))
}

export const EXCLUDED_RE = [
  /(^|\/)node_modules\//,
  /index-queue\.json$/,
]

export function isExcluded(path) {
  const norm = String(path ?? '').replace(/\\/g, '/')
  if (ENV_TEMPLATE_RE.test(norm)) return false
  if (ENV_SECRET_RE.test(norm)) return true
  return EXCLUDED_RE.some(re => re.test(norm))
}

// Resumen puro del plan de commit. El número que el humano aprueba debe ser
// el mismo conjunto que se agrega al índice, no `git diff HEAD`.
export function summarizeCommitPlan({ scoped = [], excluded = [], unscoped = [] } = {}) {
  return {
    willCommit: scoped.length,
    excluded: excluded.length,
    outOfScope: unscoped.length,
  }
}

// Verificación post-commit: el commit real debe contener todos los paths
// scoped. Los extras se ignoran (hooks/commits manuales pueden añadir cosas),
// pero un path scoped ausente deja el entregable incompleto.
export function verifyCommitPaths({ expected = [], committed = [] } = {}) {
  const norm = (p) => String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '').trim()
  const exp = new Set((expected ?? []).map(norm).filter(Boolean))
  const act = new Set((committed ?? []).map(norm).filter(Boolean))
  const missing = [...exp].filter(path => !act.has(path))
  const extra = [...act].filter(path => !exp.has(path))
  return { ok: missing.length === 0, missing, extra }
}

// B-13: docs declarados en tasks.md que están modificados fuera del scope del
// ticket (no declarados vía doc_review/doc_impact). Deben bloquear el merge en
// vez de quedar silenciosamente fuera del commit.
export function orphanTaskDocs({ unscopedDirty = [], tasksText = '', declaredDocs = [] } = {}) {
  const norm = (p) => String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '').trim()
  const declared = new Set((declaredDocs ?? []).map(norm))
  const mentioned = new Set()
  const re = /\bdocs\/[A-Za-z0-9._@%+\-/]+\.(?:md|mdx)\b/gi
  let match
  while ((match = re.exec(String(tasksText ?? ''))) !== null) mentioned.add(norm(match[0]))
  return [...new Set((unscopedDirty ?? []).map(norm))]
    .filter(p => p.startsWith('docs/') && (mentioned.has(p) || declared.has(p)))
    .filter(p => !declared.has(p))
}

// Lista recursiva de paths relativos a `root`, en formato POSIX (con /).
// Usada para specs/<T>/* y progress/playwright_<T>/*. Devuelve [] si el
// dir no existe. Normaliza separadores a '/' para matchear consistentemente
// con `git status` y con `partitionDirty` (que también normaliza).
export function listFilesRecursive(root) {
  let entries
  try { entries = readdirSync(root, { withFileTypes: true }) }
  catch { return [] }
  const out = []
  const norm = (p) => p.replace(/\\/g, '/')
  for (const e of entries) {
    if (e.isDirectory()) {
      for (const sub of listFilesRecursive(join(root, e.name))) {
        out.push(norm(join(e.name, sub)))
      }
    } else {
      out.push(e.name)
    }
  }
  return out
}

// Dado el `impl.json` (puede ser null) y la carpeta del ticket
// (`progress/<T>/`), retorna el Set de paths scoped (relativos a la raíz del
// repo, formato POSIX): declarados + todo el folder salvo drafts.
//
// `boundary`/`ignored` son opcionales: cuando se pasan, los declarados se
// filtran por la frontera source/no-source. Sin ellos, la función conserva el
// comportamiento puro histórico (tests y llamadores legacy).
export function computeScopedPaths({ impl, ticketDir, cwd, boundary = null, ignored = null, ticketId = null, additionalPaths = null }) {
  const norm = (p) => normalizeProjectPath(p)
  const scoped = new Set()
  const rejected = []
  const declared = Array.isArray(impl?.files_modified) ? impl.files_modified : []
  if (boundary) {
    const filtered = filterDeclaredPaths(declared, { ticketId, boundary, ignored })
    for (const f of filtered.accepted) scoped.add(norm(f))
    rejected.push(...filtered.rejected)
  } else {
    for (const f of declared) scoped.add(norm(f))
  }
  // Cambios ya commiteados en la branch del ticket: el diff es la fuente real,
  // no solo impl.files_modified. Los cambios de working tree ajenos no entran
  // por acá; siguen el camino de declared/partitionDirty.
  for (const raw of additionalPaths ?? []) {
    const path = norm(raw)
    if (!path) continue
    if (ignored?.has?.(path)) continue
    if (boundary) {
      const filtered = filterDeclaredPaths([path], { ticketId, boundary, ignored })
      if (filtered.accepted.length > 0) scoped.add(path)
    } else {
      scoped.add(path)
    }
  }
  // ticketDir es absoluto (<cwd>/progress/<T>): el prefijo relativo son sus
  // últimos dos segmentos. cwd se acepta por compatibilidad de firma.
  void cwd
  const prefix = norm(ticketDir ?? '').split('/').filter(Boolean).slice(-2).join('/')
  for (const rel of listFilesRecursive(ticketDir)) {
    const posix = norm(rel)
    if (/^fails\/.*\.draft\.json$/.test(posix)) continue // drafts: se purgan, no se commitean
    if (prefix) scoped.add(`${prefix}/${posix}`)
  }
  scoped.rejected = rejected
  return scoped
}

// Separa `dirtyPaths` (lo que devuelve `git status`) en tres grupos:
//   - scoped: a commitear (intersección con el scope + no excluidos)
//   - excluded: nunca se commitean (secretos, node_modules, non-source)
//   - unscoped: warning al humano (en el scope del working tree pero no
//     declarados por el programador/especs/playwright del ticket)
//
// `cwd` es el root del repo (para normalizar paths absolutos que algunas
// versiones de simple-git retornan). Devuelve paths normalizados a POSIX.
// `boundary`/`ignored` opcionales aplican la frontera del proyecto.
export function partitionDirty(dirtyPaths, scopedSet, cwd = '.', {
  boundary = null,
  ignored = null,
  ticketId = null,
} = {}) {
  const norm = (p) => normalizeProjectPath(p)
  const scoped = []
  const excluded = []
  const unscoped = []
  for (const raw of dirtyPaths) {
    const p = norm(raw)
    if (isExcluded(p)) { excluded.push(p); continue }
    if (isCliBookkeeping(p)) { excluded.push(p); continue }
    if (boundary) {
      const cls = classifyPath(p, { ticketId, boundary, ignored })
      if (!isCommitableCategory(cls.category)) {
        // Un path declarado non-source se excluye, nunca se commitea.
        if (scopedSet.has(p) || cls.category === 'non_source' || cls.category === 'tooling' || cls.category === 'ignored') {
          excluded.push(p)
          continue
        }
      }
    }
    if (scopedSet.has(p)) { scoped.push(p); continue }
    unscoped.push(p)
  }
  return { scoped, excluded, unscoped }
}
