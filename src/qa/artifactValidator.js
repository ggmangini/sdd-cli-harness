// ─── Validación de artefactos que produce el CLI ─────────────────────────────
// Reglas acotadas a los defectos reales: specs con contenido real y trazable,
// QA matrix con check ejecutable no-placeholder, cobertura de requisitos y
// consolidación por artefacto. Puro y testeable.
import { existsSync } from 'fs'
import { join } from 'path'
import { testCheckCommands, testCheckEntries } from './matrixChecks.js'
import { isPlaceholderCheck } from './checkPatterns.js'
import { preflightCheckResult } from './checkPreflight.js'
import { inferCheckType, LIVE_TYPES } from './checkType.js'
import { acceptanceContractIssues, resultContractIssues } from './acceptanceContract.js'
import { testIsMutating } from './checkEffects.js'
import { behavioralCoverage } from './behavioralCoverage.js'
import { isMeasurableStatement } from '../specs/measurable.js'
import { workPathBoundaryIssue } from '../project/scope.js'

// P-3: `lessons[].evidence` es siempre `string[]`. El mensaje nombra el campo
// y el tipo esperado para que el agente no lo confunda con un string.
export function lessonEvidenceIssues(output, label = 'qa_matrix.json') {
  const errors = []
  const lessons = Array.isArray(output?.lessons) ? output.lessons : []
  lessons.forEach((lesson, index) => {
    if (!lesson || typeof lesson !== 'object') return
    if (lesson.evidence === undefined) return
    if (!Array.isArray(lesson.evidence)) {
      const received = lesson.evidence === null ? 'null' : typeof lesson.evidence
      errors.push(
        `${label}: lessons[${index}].evidence: Expected array, received ${received} (lessons[].evidence)`
      )
      return
    }
    if (lesson.evidence.some(item => typeof item !== 'string')) {
      errors.push(
        `${label}: lessons[${index}].evidence: Expected array of strings (lessons[].evidence)`
      )
    }
  })
  return errors
}

const EXCLUDE_RE = /\b(no\s+tocar|do\s+not\s+touch|don'?t\s+touch|out\s+of\s+scope|fuera\s+de\s+alcance|no\s+modificar)\b/i
const IMPLEMENT_VERB_RE = /\b(crear|crea|crear\/modificar|modificar|modifica|implementar|implementa|a[ñn]adir|agregar|write|create|implement|modify|add)\b/i
const SOURCE_PATH_RE = /\b(?:src|app|lib|packages|services|db|migrations|scripts|tests|test)\/[A-Za-z0-9._@%+\-/]+/g
const CREATE_VERB_RE = /\b(crear|crea|nuevo|nueva|new|generar|generate|a[ñn]adir|agregar|add)\b/i
const DELETE_VERB_RE = /\b(eliminar|elimina|borrar|borra|retirar|retira|remover|remove|delete)\b/i
const DOC_INTENT_RE = /\b(docs?\/|\.md\b|readme|documento|documentaci[oó]n|informe|reporte|hallazgos|an[aá]lisis|conclusi[oó]n|resumen)\b/i
// Acepta [ ], [x] y [X]. El bloque previo al ':' puede traer complejidad
// (M), [M], etc. sin romper el identificador T{n}.
export const TASK_LINE_RE = /^-\s+\[\s?[xX]?\s?\]\s+T(\d+)\b([^:]*):\s*(.+)$/gm
// Formatos aceptados: "- R4.16: texto", "- R4.16 (temporal): texto",
// "- R4.16 [temporal]: texto" y "- R4.16 - temporal: texto".
export const REQUIREMENT_LINE_RE = /^-\s+(R\d+\.\d+)\s*(?:(?:\([^)]*\)|\[[^\]]*\]|-\s*[^:]+))?\s*:\s*(.*)$/gm
const REQUIREMENT_LIKE_RE = /^\s*-\s+R\d+(?:\.\d+)?\b/
const TRACE_MARKER_RE = /(?:traza|trazabilidad|cubre)\s*:\s*([^)]*)/gi
const REQUIREMENT_REF_RE = /\bR\d+(?:\.\d+)?\b/g
const OPEN_QUESTION_RE = /^\s*-\s*open question\b/im
// Routing de contenido: las tasks no van en requirements/design/architecture;
// las definiciones R no van en tasks.
const TASK_ITEM_ANY_RE = /^\s*-\s*\[\s?[xX]?\s?\]\s*T\d+\b/m
const REQUIREMENT_DEF_ANY_RE = /^\s*-\s*R\d+(?:\.\d+)?\s*(?:(?:\([^)]*\)|\[[^\]]*\]|-\s*[^:]+))?\s*:/m

// Las trazas pueden venir en uno o varios grupos:
//   (traza: R1.1)
//   (traza: R1.1, R3.1)
//   (traza: R1.1; cubre: R3.1)
// No se acepta "open question" como traza en aprobación.
export function extractTaskTraces(line) {
  const refs = new Set()
  for (const match of String(line).matchAll(TRACE_MARKER_RE)) {
    for (const ref of match[1].match(REQUIREMENT_REF_RE) ?? []) refs.add(ref)
  }
  return [...refs]
}

export function extractRequirementIds(requirements = '') {
  const ids = new Set()
  for (const match of String(requirements).matchAll(REQUIREMENT_LINE_RE)) {
    // Una línea de Open question no cuenta como requisito.
    if (/^\s*open question\b/i.test(match[2])) continue
    ids.add(match[1])
  }
  return ids
}

// Líneas que parecen un requisito (`- R4.16...`) pero no cumplen ninguno de
// los formatos aceptados. Se diagnostican como formato, nunca como
// "requisito inexistente".
export function findMalformedRequirementLines(requirements = '') {
  const accepted = new RegExp(REQUIREMENT_LINE_RE.source, 'i')
  const malformed = []
  String(requirements).split('\n').forEach((line, index) => {
    if (!REQUIREMENT_LIKE_RE.test(line)) return
    if (accepted.test(line.trim())) return
    malformed.push({ line: index + 1, text: line.trim() })
  })
  return malformed
}

export function extractRequirementMetadata(requirements = '') {
  const lines = String(requirements).split('\n')
  const out = []
  const single = new RegExp(REQUIREMENT_LINE_RE.source, 'i')
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(single)
    if (!match) continue
    const meta = { id: match[1], text: match[2].trim(), source: '', measured_at: '' }
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j].trim()
      if (/^##\s+/.test(line)) break
      const source = line.match(/^[-*]?\s*source\s*:\s*(.+)$/i)
      if (source) { meta.source = source[1].trim(); continue }
      const measured = line.match(/^[-*]?\s*measured_at\s*:\s*(.+)$/i)
      if (measured) { meta.measured_at = measured[1].trim(); continue }
      if (/^-\s+/.test(line) || line === '') break
    }
    out.push(meta)
  }
  return out
}

function requirementExists(requirementIds, ref) {
  if (requirementIds.has(ref)) return true
  return [...requirementIds].some(id => id.startsWith(`${ref}.`))
}

function nonOpenBullet(text) {
  return String(text)
    .split('\n')
    .map(line => line.trim())
    .some(line => /^-\s+/.test(line) && !/^-\s+open question\b/i.test(line))
}

export function validateArchitectureDoc(architecture = '') {
  const errors = []
  if (TASK_ITEM_ANY_RE.test(String(architecture))) {
    errors.push('architecture.md: contiene tasks de ticket; esas van en progress/<ticket>/specs/tasks.md.')
  }
  return errors
}

export function validateSpecs({
  requirements = '',
  design = '',
  tasks = '',
  enforceMeasurable = true,
  cwd = null,
  // Modo read-only/spike: SOLO metadata estructurada (state/discovery) o
  // opción explícita. Nunca se infiere por palabras sueltas en el texto.
  readOnly = false,
  // Frontera opcional: si se pasa ticketId, rechaza paths de otro ticket y
  // paths de trabajo fuera de source_paths/source_exceptions/docs declarados.
  boundary = null,
  ticketId = null,
} = {}) {
  const errors = []
  const req = String(requirements)
  const des = String(design)
  const tsk = String(tasks)

  const requirementIds = extractRequirementIds(req)
  const malformedRequirements = findMalformedRequirementLines(req)
  if (!/^##\s+R\d+/m.test(req) && requirementIds.size === 0 && malformedRequirements.length === 0) {
    errors.push('requirements.md: falta al menos un bloque R{n}.')
  }
  if (requirementIds.size === 0 && malformedRequirements.length === 0) {
    errors.push('requirements.md: no contiene requisitos reales (solo open questions o punteros).')
  }
  for (const bad of malformedRequirements) {
    errors.push(
      `requirements.md:${bad.line}: formato de requisito inválido: "${bad.text}" ` +
      `(esperado "- R{n}.{m}: texto", "- R{n}.{m} (nota): texto" o "- R{n}.{m} - nota: texto").`
    )
  }
  // Un literal medible (2s, 100MB, 50 requests...) exige fuente y fecha de
  // medición. Sin ellas no se aprueba: debe quedar como open question.
  // `enforceMeasurable: false` se usa para tickets ya cerrados con specs
  // legados: se mantienen legibles sin reescribir su contrato.
  if (enforceMeasurable) for (const meta of extractRequirementMetadata(req)) {
    if (/^open question\b/i.test(meta.text)) continue
    if (!isMeasurableStatement(meta.text)) continue
    if (!meta.source || !meta.measured_at) {
      errors.push(
        `requirements.md: ${meta.id} es medible pero no declara "source" y "measured_at" ` +
        `(usa una línea "  - source: ..." y "  - measured_at: YYYY-MM-DD", o conviértelo en open question).`
      )
      continue
    }
    if (!/^\d{4}-\d{2}-\d{2}/.test(meta.measured_at)) {
      errors.push(`requirements.md: ${meta.id} measured_at debe ser una fecha YYYY-MM-DD (recibido: ${meta.measured_at}).`)
    }
  }
  if (OPEN_QUESTION_RE.test(req)) {
    errors.push('requirements.md: contiene Open questions sin resolver; complétalas o elimínalas antes de aprobar.')
  }
  if (TASK_ITEM_ANY_RE.test(req)) {
    errors.push('requirements.md: contiene tasks de implementación; esas van en tasks.md.')
  }

  if (EXCLUDE_RE.test(des)) {
    errors.push(
      'design.md: no listes archivos fuera de alcance ni uses "no tocar"/"no modificar"/"fuera de alcance". ' +
      'Omite esos archivos del design; si la exclusión es una decisión pendiente, abrí una open question.'
    )
  }
  if (!nonOpenBullet(des)) {
    errors.push('design.md: no contiene componentes concretos (solo open questions o texto vacío).')
  }
  if (OPEN_QUESTION_RE.test(des)) {
    errors.push('design.md: contiene Open questions sin resolver; complétalas o elimínalas antes de aprobar.')
  }
  if (TASK_ITEM_ANY_RE.test(des)) {
    errors.push('design.md: contiene tasks de implementación; esas van en tasks.md.')
  }
  if (REQUIREMENT_DEF_ANY_RE.test(tsk)) {
    errors.push('tasks.md: contiene definiciones de requisitos; esas van en requirements.md.')
  }

  const taskLines = [...tsk.matchAll(TASK_LINE_RE)].map(m => m[0])
  if (taskLines.length === 0) {
    errors.push('tasks.md: no contiene tasks con formato "- [ ] T{n}: ...".')
  }
  for (const line of taskLines) {
    // Las tasks generadas por el CLI por falta de datos no son una traza humana:
    // no deben bloquear su propio gate.
    if (/\[generated\]/.test(line)) continue
    const traces = extractTaskTraces(line)
    if (traces.length === 0) {
      const reason = /open question/i.test(line)
        ? 'usa "open question" en vez de una traza R{n}'
        : 'no tiene traza R{n}'
      errors.push(
        `tasks.md: task ${reason}: ${line.trim()} ` +
        `(formatos: "(traza: R1.1)", "(traza: R1.1, R3.1)", "(traza: R1.1; cubre: R3.1)")`
      )
      continue
    }
    const missing = traces.filter(ref => !requirementExists(requirementIds, ref))
    if (missing.length > 0) {
      errors.push(`tasks.md: task traza a requisito inexistente (${missing.join(', ')}): ${line.trim()}`)
    }
  }
  if (readOnly === true) {
    for (const line of taskLines) {
      const positive = String(line).replace(/\bno\s+(crear|modificar|tocar|implementar|a[ñn]adir|agregar)\b/gi, '')
      const paths = [...positive.matchAll(new RegExp(SOURCE_PATH_RE.source, 'g'))].map(m => m[0])
      // Un spike puede crear documentación (docs/, *.md); lo que contradice el
      // modo read-only es tocar código fuente o "implementar" sin ser un doc.
      const docOnly = DOC_INTENT_RE.test(positive) && paths.length === 0
      if (paths.length > 0 || (IMPLEMENT_VERB_RE.test(positive) && !docOnly)) {
        errors.push(
          `tasks.md: la tarea contradice el modo read-only/spike del ticket: ${line.trim()}`
        )
      }
    }
  }
  if (cwd) {
    // Un archivo puede no existir aún si otra task de la MISMA spec lo crea.
    // Sin esto, T1 "crear src/a.js" + T2 "modificar src/a.js" fallaba en T2.
    const createdPaths = new Set()
    for (const line of taskLines) {
      const positive = String(line).replace(/\bno\s+(crear|modificar|tocar|implementar|a[ñn]adir|agregar)\b/gi, '')
      if (!CREATE_VERB_RE.test(positive)) continue
      for (const m of positive.matchAll(new RegExp(SOURCE_PATH_RE.source, 'g'))) createdPaths.add(m[0])
    }
    for (const line of taskLines) {
      const positive = String(line).replace(/\bno\s+(crear|modificar|tocar|implementar|a[ñn]adir|agregar|eliminar|borrar|retirar|remover|remove|delete)\b/gi, '')
      const paths = [...positive.matchAll(new RegExp(SOURCE_PATH_RE.source, 'g'))].map(m => m[0])
      for (const path of paths) {
        if (existsSync(join(cwd, path))) continue
        if (CREATE_VERB_RE.test(positive) || DELETE_VERB_RE.test(positive) || createdPaths.has(path)) continue
        errors.push(
          `tasks.md: la tarea modifica un archivo inexistente (${path}): ${line.trim()}. ` +
          `Si el archivo es nuevo, usa "Crear ${path}" o declara otra tarea que lo cree.`
        )
      }
    }
  }
  if (OPEN_QUESTION_RE.test(tsk)) {
    errors.push('tasks.md: contiene Open questions sin resolver; complétalas o elimínalas antes de aprobar.')
  }

  if (ticketId) {
    const scopeText = [req, des, tsk].join('\n')
    const candidates = new Set()
    const pathPatterns = [
      SOURCE_PATH_RE,
      /\bprogress\/[A-Za-z0-9._-]+\/[A-Za-z0-9._@%+\-/]+/g,
      /\bdocs\/[A-Za-z0-9._@%+\-/]+\.(?:md|mdx)\b/g,
    ]
    for (const pattern of pathPatterns) {
      for (const match of scopeText.matchAll(pattern)) candidates.add(match[0])
    }
    for (const path of candidates) {
      const issue = workPathBoundaryIssue(path, { ticketId, boundary })
      if (issue) {
        errors.push(`specs: ruta "${path}" fuera de la frontera del ticket: ${issue}.`)
      }
    }
  }

  return errors
}

const MAX_AUTOMATED_PER_ARTIFACT = 3

// §4.5/D4: un check no puede verificar "cómo se implementó" (regex/grep sobre
// tokens, comentarios, nombres internos o texto del código). Los contratos
// estáticos legítimos se validan parseando manifiesto/JSON/AST/schema.
const FORBIDDEN_INSPECTION_RE = /\b(?:grep|egrep|fgrep|rg|ripgrep|findstr|Select-String)\b/i
const FILE_READ_IN_COMMAND_RE = /\b(?:readFileSync|readFile|Get-Content|cat)\b/i
const REGEX_USE_IN_COMMAND_RE = /\bnew\s+RegExp\s*\(|\.(?:test|match|matchAll)\s*\(|\/[^/\n]+\/[gimsuy]*\.(?:test|exec)\s*\(/

export function implementationInspectionIssue(command) {
  const cmd = String(command ?? '')
  if (!cmd.trim()) return null
  if (FORBIDDEN_INSPECTION_RE.test(cmd)) {
    return 'usa grep/rg/findstr/Select-String sobre texto o código'
  }
  if (FILE_READ_IN_COMMAND_RE.test(cmd) && REGEX_USE_IN_COMMAND_RE.test(cmd)) {
    return 'lee un archivo y aplica regex/match sobre su contenido (tokens/comentarios/estructura)'
  }
  return null
}

export function admissibilityIssues(qaMatrix = {}, { requirements = '' } = {}) {
  const errors = []
  const automated = Array.isArray(qaMatrix?.automated_tests) ? qaMatrix.automated_tests : []
  const requirementIds = extractRequirementIds(requirements)
  for (const test of automated) {
    const name = String(test?.name ?? '').trim() || 'sin-nombre'
    const covers = declaredCovers(test)
    if (covers.length === 0) {
      errors.push(
        `qa_matrix.json: "${name}" no declara "covers" (§4.5): todo automated_tests[].covers debe trazar a un R{n} existente.`
      )
    } else if (requirementIds.size > 0) {
      const unknown = covers.filter(ref => !requirementExists(requirementIds, ref))
      if (unknown.length > 0) {
        errors.push(
          `qa_matrix.json: "${name}" cubre requisitos inexistentes (§4.5): ${unknown.join(', ')}.`
        )
      }
    }
    for (const entry of testCheckEntries(test)) {
      const command = typeof entry === 'string' ? entry : entry?.command
      if (!command) continue
      const issue = implementationInspectionIssue(command)
      if (issue) {
        errors.push(
          `qa_matrix.json: "${name}" check prohibido (§4.5/D4): ${issue}. ` +
          'Verificá un criterio observable de R/DA/NFR; prohibido regex/grep sobre tokens, comentarios, nombres internos o estructura del código. ' +
          'Usá `static` solo para contratos reales (manifiesto/JSON/AST/schema) o un check vivo.'
        )
      }
    }
    const threshold = String(test?.result_threshold ?? '').trim()
    const resultKind = String(test?.result_kind ?? '').trim()
    if (threshold || ['security', 'coverage'].includes(resultKind)) {
      const source = Array.isArray(test?.source)
        ? test.source.map(String).filter(Boolean)
        : String(test?.source ?? '').split(/[,\s]+/).filter(Boolean)
      const measuredAt = String(test?.measured_at ?? '').trim()
      if (source.length === 0 || !measuredAt) {
        errors.push(
          `qa_matrix.json: "${name}" declara umbral/resultado medible sin "source" y "measured_at" (§4.5.6; o es Open question).`
        )
      }
    }
  }
  return errors
}

export function declaredCovers(test = {}) {
  const raw = test?.covers
  const values = Array.isArray(raw)
    ? raw
    : (typeof raw === 'string' ? raw.split(/[,\s]+/) : [])
  const text = values.map(String).join('\n').trim()
  return text ? [...new Set(text.match(REQUIREMENT_REF_RE) ?? [])] : []
}

export function extractTestRequirementRefs(test = {}) {
  const declared = declaredCovers(test)
  const text = [
    ...declared,
    test?.name,
    test?.description,
    test?.steps,
    test?.expected,
  ].filter(Boolean).join('\n')
  return [...new Set(text.match(REQUIREMENT_REF_RE) ?? [])]
}

function preconditionCommand(test = {}) {
  const raw = test?.precondition
  if (typeof raw === 'string') return raw.trim()
  return String(raw?.command ?? '').trim()
}

function formatPreflightIssues(issues = []) {
  return issues.map(issue => {
    const where = issue.file
      ? ` [${issue.file}${issue.line ? `:${issue.line}` : ''}${issue.column ? `:${issue.column}` : ''}]`
      : (issue.line ? ` [línea ${issue.line}${issue.column ? `:${issue.column}` : ''}]` : '')
    return `${issue.error}${where}`
  }).join('; ')
}

function readOnlyIssues(test = {}, name = 'sin-nombre') {
  const entries = Array.isArray(test?.checks) ? test.checks : []
  // Definición única (checkEffects): test-level read_only solo vale si TODOS
  // los checks son read-only; cualquier action/setup/mutates/cleanup/write lo
  // vuelve contradictorio. A nivel entry, read_only choca con mutación propia
  // o con flags mutantes del test.
  const testConflict = test?.read_only === true && testIsMutating(test, entries)
  const entryConflict = entries.some(entry =>
    entry && typeof entry === 'object' && entry.read_only === true &&
    testIsMutating(test, [entry])
  )
  if (!testConflict && !entryConflict) return []
  return [
    `qa_matrix.json: "${name}" declara read_only junto con mutates/requires_clean/cleanup/acción; ` +
    'un check mutante no se probea.',
  ]
}

function mcpCheckIssues(entry = {}, name = 'sin-nombre') {
  const issues = []
  const mcp = entry.mcp ?? {}
  if (!String(mcp.server ?? '').trim()) issues.push(`qa_matrix.json: "${name}" check MCP requiere mcp.server`)
  if (!String(mcp.tool ?? '').trim()) issues.push(`qa_matrix.json: "${name}" check MCP requiere mcp.tool`)
  if (mcp.args !== undefined && (mcp.args === null || typeof mcp.args !== 'object' || Array.isArray(mcp.args))) {
    issues.push(`qa_matrix.json: "${name}" check MCP mcp.args debe ser un objeto`)
  }
  const expected = entry.expected
  if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
    for (const key of ['matches', 'text_regex']) {
      if (expected[key] === undefined) continue
      try { new RegExp(String(expected[key])) } catch (err) {
        issues.push(`qa_matrix.json: "${name}" check MCP expected.${key} inválido: ${err.message}`)
      }
    }
    if (expected.json_path !== undefined && typeof expected.json_path !== 'string') {
      issues.push(`qa_matrix.json: "${name}" check MCP expected.json_path debe ser string`)
    }
  }
  return issues
}

function timeoutBudgetIssues(qaMatrix, execution = {}) {  if (execution?.require_timeout_for_live !== true) return []
  const errors = []
  const defaults = execution?.timeouts ?? {}
  const tests = [
    ...(qaMatrix?.automated_tests ?? []).map(test => ({ test, manual: false })),
    ...(qaMatrix?.manual_tests ?? []).map(test => ({ test, manual: true })),
  ]
  for (const { test, manual } of tests) {
    const name = String(test?.name ?? 'sin-nombre')
    const type = inferCheckType(test, { manual })
    const mutating = test?.mutates === true || test?.requires_clean === true ||
      testCheckEntries(test).some(entry => entry?.mutates === true || entry?.requires_clean === true)
    if (!LIVE_TYPES.has(type) && !mutating) continue
    const entries = testCheckEntries(test)
    const hasDefault = Number(defaults[type] ?? defaults.mutating ?? 0) > 0
    for (const entry of entries) {
      const explicit = Number(entry?.timeout_ms ?? test?.timeout_ms ?? 0)
      if (explicit > 0 || hasDefault) continue
      errors.push(
        `qa_matrix.json: "${name}" es ${mutating ? 'mutating' : type} y no declara timeout_ms ` +
        `(o qa.execution.timeouts["${mutating ? 'mutating' : type}"]).`
      )
    }
  }
  return errors
}

export function validateQaMatrix(qaMatrix = {}, {
  requirements = '',
  cwd = process.cwd(),
  contractMode = 'legacy',
  execution = null,
  postImplMatrix = false,
} = {}) {
  const errors = []
  const automated = Array.isArray(qaMatrix?.automated_tests) ? qaMatrix.automated_tests : []
  const manual = Array.isArray(qaMatrix?.manual_tests) ? qaMatrix.manual_tests : []
  errors.push(...lessonEvidenceIssues(qaMatrix, 'qa_matrix.json'))
  const requirementIds = extractRequirementIds(requirements)
  const covered = new Set()
  const artifactGroups = new Map()
  const seen = new Set()

  for (const test of automated) {
    const name = String(test?.name ?? '').trim() || 'sin-nombre'
    const commands = testCheckCommands(test)
    const key = name.toLowerCase()
    errors.push(...acceptanceContractIssues(test, name, { contractMode }))
    errors.push(...resultContractIssues(test, name, {
      contractMode, entries: testCheckEntries(test), automated: true,
    }))
    errors.push(...readOnlyIssues(test, name))
    if (seen.has(key)) errors.push(`qa_matrix.json: nombre de test duplicado: "${name}".`)
    seen.add(key)
    if (!String(test?.artifact ?? '').trim() && test?.global !== true) {
      errors.push(
        `qa_matrix.json: "${name}" es automated y no declara "artifact" no vacío ` +
        `ni "global": true. Sin artifact no se aplica el tope de consolidación.`
      )
    }
    if (requirementIds.size > 0 && declaredCovers(test).length === 0) {
      errors.push(
        `qa_matrix.json: "${name}" es automated y no declara "covers" explícito. ` +
        `El texto libre ya no sustituye la trazabilidad de un test automatizado.`
      )
    }
    const hasResultCheck = testCheckEntries(test).some(entry => entry.test_result || entry.type === 'test_result')
    if (commands.length === 0 && !hasResultCheck) {
      errors.push(`qa_matrix.json: "${name}" es automated pero no tiene check/checks.`)
      continue
    }
    {
      const entries = Array.isArray(test?.checks) ? test.checks : []
      const hasMcpCleanup = (value) => {
        if (!value) return false
        const list = Array.isArray(value) ? value : [value]
        return list.some(item => item && typeof item === 'object' && String(item.server ?? '').trim() && String(item.tool ?? '').trim())
      }
      const entryMutates = entries.some(e => typeof e === 'object' && (e?.mutates === true || e?.mcp?.mode === 'write'))
      const entryRequiresClean = entries.some(e => typeof e === 'object' && e?.requires_clean === true)
      const entryCleanup = entries.some(e => typeof e === 'object' &&
        ((Array.isArray(e?.cleanup) ? e.cleanup.length > 0 : String(e?.cleanup ?? '').trim()) ||
          hasMcpCleanup(e?.cleanup_mcp)))
      const hasCleanup = Boolean(String(test?.cleanup ?? '').trim()) || entryCleanup || hasMcpCleanup(test?.cleanup_mcp)
      if ((test?.mutates === true || entryMutates || test?.requires_clean === true || entryRequiresClean) && !hasCleanup) {
        errors.push(
          `qa_matrix.json: "${name}" declara mutates/requires_clean pero no tiene cleanup ejecutable. ` +
          'Un check que muta estado debe restaurarlo o el gate queda contaminado.'
        )
      }
    }
    for (const entry of testCheckEntries(test)) {
      if (entry.mcp) {
        errors.push(...mcpCheckIssues(entry, name))
        continue
      }
      const check = entry.command
      if (isPlaceholderCheck(check)) {
        errors.push(`qa_matrix.json: "${name}" tiene un check placeholder/no-op: ${check}`)
      }
      const preflight = preflightCheckResult(check, { cwd })
      if (preflight.errors.length > 0) {
        errors.push(`qa_matrix.json: "${name}" check inválido: ${formatPreflightIssues(preflight.issues)}`)
      }
    }
    const precondition = preconditionCommand(test)
    if (precondition) {
      const preflight = preflightCheckResult(precondition, { cwd })
      if (preflight.errors.length > 0) {
        errors.push(`qa_matrix.json: "${name}" precondición inválida: ${formatPreflightIssues(preflight.issues)}`)
      }
    }
    const refs = registerCoverage(test, requirementIds, covered, errors, {
      strict: requirementIds.size > 0,
    })
    trackArtifact(test, name, artifactGroups)
    if (requirementIds.size > 0 && refs.length === 0) {
      errors.push(`qa_matrix.json: "${name}" no traza ningún requisito en "covers".`)
    }
  }

  for (const test of manual) {
    const name = String(test?.name ?? '').trim() || 'sin-nombre'
    const steps = String(test?.steps ?? '').trim()
    const expected = String(test?.expected ?? '').trim()
    const commands = testCheckCommands(test)
    const key = name.toLowerCase()
    errors.push(...acceptanceContractIssues(test, name, { contractMode }))
    errors.push(...resultContractIssues(test, name, {
      contractMode, entries: testCheckEntries(test), automated: false,
    }))
    errors.push(...readOnlyIssues(test, name))
    if (seen.has(key)) errors.push(`qa_matrix.json: nombre de test duplicado: "${name}".`)
    seen.add(key)
    if (!steps) errors.push(`qa_matrix.json: "${name}" es manual pero no tiene steps.`)
    if (!expected) errors.push(`qa_matrix.json: "${name}" es manual pero no tiene expected.`)
    {
      const entries = Array.isArray(test?.checks) ? test.checks : []
      const hasMcpCleanup = (value) => {
        if (!value) return false
        const list = Array.isArray(value) ? value : [value]
        return list.some(item => item && typeof item === 'object' && String(item.server ?? '').trim() && String(item.tool ?? '').trim())
      }
      const entryMutates = entries.some(e => typeof e === 'object' && (e?.mutates === true || e?.mcp?.mode === 'write'))
      const entryRequiresClean = entries.some(e => typeof e === 'object' && e?.requires_clean === true)
      const entryCleanup = entries.some(e => typeof e === 'object' &&
        ((Array.isArray(e?.cleanup) ? e.cleanup.length > 0 : String(e?.cleanup ?? '').trim()) ||
          hasMcpCleanup(e?.cleanup_mcp)))
      const hasCleanup = Boolean(String(test?.cleanup ?? '').trim()) || entryCleanup || hasMcpCleanup(test?.cleanup_mcp)
      if ((test?.mutates === true || entryMutates || test?.requires_clean === true || entryRequiresClean) && !hasCleanup) {
        errors.push(
          `qa_matrix.json: "${name}" declara mutates/requires_clean pero no tiene cleanup ejecutable.`
        )
      }
    }
    for (const entry of testCheckEntries(test)) {
      if (entry.mcp) {
        errors.push(...mcpCheckIssues(entry, name))
        continue
      }
      const check = entry.command
      if (isPlaceholderCheck(check)) {
        errors.push(`qa_matrix.json: "${name}" tiene un check placeholder/no-op: ${check}`)
      }
      const preflight = preflightCheckResult(check, { cwd })
      if (preflight.errors.length > 0) {
        errors.push(`qa_matrix.json: "${name}" check inválido: ${formatPreflightIssues(preflight.issues)}`)
      }
    }
    const precondition = preconditionCommand(test)
    if (precondition) {
      const preflight = preflightCheckResult(precondition, { cwd })
      if (preflight.errors.length > 0) {
        errors.push(`qa_matrix.json: "${name}" precondición inválida: ${formatPreflightIssues(preflight.issues)}`)
      }
    }
    const refs = registerCoverage(test, requirementIds, covered, errors)
    if (requirementIds.size > 0 && refs.length === 0) {
      errors.push(`qa_matrix.json: "${name}" no traza ningún requisito (usa "covers": ["R1.1"]).`)
    }
  }

  // Una matriz completamente vacía conserva el camino de exención humana de
  // Gate 2; la cobertura solo se exige cuando hay al menos un test.
  if (requirementIds.size > 0 && (automated.length + manual.length) > 0) {
    const missing = [...requirementIds].filter(id => !covered.has(id))
    if (missing.length > 0) {
      errors.push(
        `qa_matrix.json: requisitos sin test: ${missing.join(', ')}. ` +
        `Cada R{n}.{m} debe aparecer en el "covers" de al menos un test.`
      )
    }
  }

  if (postImplMatrix) {
    errors.push(...admissibilityIssues(qaMatrix, { requirements }))
  }

  if (contractMode === 'strict' || postImplMatrix) {
    for (const row of behavioralCoverage(qaMatrix).gaps) {
      errors.push(
        `qa_matrix.json: ${row.requirement} es comportamiento y solo tiene checks static ` +
        '(static_reason no cubre comportamiento por sí solo). ' +
        'Agrega un check vivo (live-*) o un test manual; usa static solo para contratos estáticos reales.'
      )
    }
  }

  for (const [artifact, tests] of artifactGroups) {
    if (tests.length > MAX_AUTOMATED_PER_ARTIFACT) {
      errors.push(
        `qa_matrix.json: ${tests.length} tests automatizados sobre el artefacto "${artifact}" ` +
        `(máximo ${MAX_AUTOMATED_PER_ARTIFACT}). Consolídalos en un test con varios "checks".`
      )
    }
  }

  errors.push(...timeoutBudgetIssues(qaMatrix, execution))

  return errors
}

function registerCoverage(test, requirementIds, covered, errors, { strict = false } = {}) {
  const refs = strict ? declaredCovers(test) : extractTestRequirementRefs(test)
  if (requirementIds.size === 0) return refs
  const unknown = refs.filter(ref => !requirementExists(requirementIds, ref))
  if (unknown.length > 0) {
    errors.push(
      `qa_matrix.json: "${test?.name ?? 'sin-nombre'}" cubre requisitos inexistentes: ${unknown.join(', ')}.`
    )
  }
  for (const ref of refs) {
    if (requirementExists(requirementIds, ref)) covered.add(ref)
  }
  return refs
}

function trackArtifact(test, name, groups) {
  const artifact = String(test?.artifact ?? '').trim()
  if (!artifact) return
  if (!groups.has(artifact)) groups.set(artifact, [])
  groups.get(artifact).push(name)
}
