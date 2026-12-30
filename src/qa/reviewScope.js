import fsExtra from 'fs-extra'
import { createHash } from 'crypto'
import { join } from 'path'

const { readFile, pathExists } = fsExtra

const FIXED_SCOPE_FILES = [
  'progress/<ticket>/specs/requirements.md',
  'progress/<ticket>/specs/design.md',
  'progress/<ticket>/specs/tasks.md',
  'docs/architecture.md',
]

// El contrato de cobertura es producto: qué test cubre qué requisito. La
// implementación del check (comando), umbral, resultado esperado y source son
// instrumento/evidencia y no deben invalidar el review del código. Este hash
// solo incluye identidad y trazabilidad.
function qaCoverageContract(qaMatrix = {}) {
  const tests = [...(qaMatrix?.automated_tests ?? []), ...(qaMatrix?.manual_tests ?? [])]
    .map(test => ({
      name: String(test?.name ?? ''),
      artifact: String(test?.artifact ?? ''),
      covers: [...new Set(Array.isArray(test?.covers) ? test.covers : [])].sort(),
      basis: test?.basis ?? null,
      type: test?.type ?? null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
  return tests
}

// Versión del contrato de scope de review. v2 excluye `arch_diff.md` (handoff
// documental) del hash de producto; v1 legacy lo incluía si estaba en
// files_modified. Se conserva fallback legacy para no reabrir reviews vigentes.
export const REVIEW_SCOPE_VERSION = 2

export function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function normalized(path) {
  return String(path ?? '').replace(/\\/g, '/').replace(/^\.\//, '').trim()
}

async function pathHash(cwd, rel) {
  const file = join(cwd, rel)
  if (!await pathExists(file)) return 'missing'
  try {
    return sha256(await readFile(file))
  } catch {
    return 'unreadable'
  }
}

// Contrato de producto de impl.json. La evidencia de ejecución no es
// producto: cambiar tests_run/gates no debe invalidar un review del código.
// artifacts/open_questions tampoco son contrato. Compartido con snapshot.js
// para que ambos hashes usen exactamente el mismo criterio.
export function implProductContract(impl) {
  if (!impl || typeof impl !== 'object' || Array.isArray(impl)) return null
  const { artifacts, tests_run, gates, open_questions, ...contract } = impl
  return contract
}

function implContract(impl) {
  return implProductContract(impl)
}

export async function reviewScopeEntries(featureId, cwd = process.cwd(), { impl = undefined, legacy = false } = {}) {
  let implObj = impl
  if (implObj === undefined) {
    try {
      const raw = await readFile(join(cwd, 'progress', featureId, 'impl.json'), 'utf8')
      implObj = JSON.parse(raw.replace(/^\uFEFF/, ''))
    } catch {
      implObj = null
    }
  }

  const entries = new Map()
  entries.set('impl.contract', sha256(JSON.stringify(implContract(implObj))))

  // La arquitectura es contrato de producto solo cuando el ticket la impacta.
  // Un cambio documental de otro ticket no debe invalidar este review.
  let includeArchitecture = true
  try {
    const discovery = JSON.parse((await readFile(join(cwd, 'progress', featureId, 'discovery.json'), 'utf8')).replace(/^\uFEFF/, ''))
    if (discovery && discovery.arch_impact === false) includeArchitecture = false
  } catch { /* sin discovery: mantener compatibilidad */ }

  const files = Array.isArray(implObj?.files_modified) ? implObj.files_modified : []
  // qa_matrix.json tiene hash especializado (coverage): cambiar solo checks o
  // instrumento no debe invalidar el review del código. arch_diff.md es
  // handoff/bookkeeping documental (v2): no entra al hash de producto.
  const specialized = new Set([`progress/${featureId}/qa_matrix.json`])
  if (!legacy) specialized.add(`progress/${featureId}/arch_diff.md`)
  for (const raw of [...files].map(normalized).filter(Boolean).sort()) {
    if (specialized.has(raw)) continue
    entries.set(raw, await pathHash(cwd, raw))
  }
  if (legacy) {
    const archRel = `progress/${featureId}/arch_diff.md`
    if (!entries.has(archRel) && await pathExists(join(cwd, archRel))) {
      entries.set(archRel, await pathHash(cwd, archRel))
    }
  }

  // Los docs declarados en doc_impact/doc_review NO forman parte del scope de
  // código: su cumplimiento lo valida el gate documental/commitScope. Incluirlos
  // acá hacía que el propio handoff documental invalidara el review de código.

  for (const template of FIXED_SCOPE_FILES) {
    const rel = template.replace('<ticket>', featureId)
    if (rel === 'docs/architecture.md' && includeArchitecture === false) continue
    entries.set(rel, await pathHash(cwd, rel))
  }

  // Cobertura de la matriz: identidad/trazabilidad, no comandos de check.
  const qaRel = `progress/${featureId}/qa_matrix.json`
  const qaPath = join(cwd, qaRel)
  if (await pathExists(qaPath)) {
    try {
      const qa = JSON.parse((await readFile(qaPath, 'utf8')).replace(/^\uFEFF/, ''))
      entries.set(
        `progress/${featureId}/qa_matrix#coverage`,
        sha256(JSON.stringify(qaCoverageContract(qa)))
      )
    } catch {
      entries.set(`progress/${featureId}/qa_matrix#coverage`, 'unreadable')
    }
  }

  return [...entries.entries()]
    .map(([path, hash]) => ({ path, hash }))
    .sort((a, b) => a.path.localeCompare(b.path))
}

export async function reviewScopeHash(featureId, cwd = process.cwd(), options = {}) {
  const entries = await reviewScopeEntries(featureId, cwd, options)
  return sha256(JSON.stringify(entries))
}
