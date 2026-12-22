import * as jira from './client.js'
import { addTestCase } from '../state/featureList.js'
import { TC_CATEGORY_LABELS } from './labels.js'
import chalk from 'chalk'

export const PASS_STATUSES = ['Pass', 'Done', 'Passed', 'Closed', 'Resolved', 'Complete']

// Statuses to try when transitioning (in order of preference)
export const TRANSITION_TARGETS = ['Pass', 'Done', 'Passed', 'Closed', 'Resolved', 'Complete']

// ─── Create test cases from QA matrix ────────────────────────────────────────

export function normalizeTCName(summary) {
  return (summary ?? '').replace(/^\[[^\]]+\]\s*/, '').toLowerCase().trim()
}

const MAX_LABEL_LENGTH = 255
// Jira no admite espacios en labels. El proyecto ya usa `:` en labels propios
// (harness:ready, harness:tc-*), así que el patrón debe permitirlo.
const JIRA_LABEL_RE = /^[\p{L}\p{N}_.:-]+$/u

// `granularity` es texto libre en la matriz. Se filtran los valores que Jira
// rechazaría y se devuelven aparte para avisar en vez de perder el TC entero.
export function validateGranularityLabels(granularity = []) {
  const labels = []
  const dropped = []
  const values = Array.isArray(granularity) ? granularity : []
  for (const raw of values) {
    const value = String(raw ?? '').trim()
    if (!value) continue
    if (value.length > MAX_LABEL_LENGTH || !JIRA_LABEL_RE.test(value)) {
      dropped.push(value)
      continue
    }
    if (!labels.includes(value)) labels.push(value)
  }
  return { labels, dropped }
}

// Jira devuelve a menudo `{ errorMessages: [], errors: { labels: '...' } }`.
// `??` no cae al fallback cuando join() devuelve ''; por eso se compone el
// detalle explícitamente y se garantiza que nunca quede vacío.
export function formatJiraError(err) {
  const data = err?.response?.data
  const parts = []

  if (Array.isArray(data?.errorMessages)) {
    parts.push(...data.errorMessages.filter(Boolean))
  }
  if (data?.errors && typeof data.errors === 'object') {
    for (const [field, message] of Object.entries(data.errors)) {
      const text = Array.isArray(message)
        ? message.filter(Boolean).join(', ')
        : typeof message === 'string'
          ? message
          : JSON.stringify(message)
      if (text) parts.push(`${field}: ${text}`)
    }
  }
  if (parts.length === 0 && err?.response?.status) {
    let body = ''
    try { body = data === undefined ? '' : JSON.stringify(data) } catch { body = String(data) }
    parts.push(`HTTP ${err.response.status}${body ? `: ${body}` : ''}`)
  }
  if (parts.length === 0) {
    parts.push(err?.message || 'Error desconocido al crear el test case')
  }
  return parts.join('; ')
}

// Nombres de TCs ya existentes para el padre (linkeados vía issuelink "tests"
// e hijos vía campo parent — legado; un TC huérfano puede existir sin link).
async function collectExistingTCNames(parentTicketId) {
  const names = new Set()
  try {
    const linked = await getLinkedTestCases(parentTicketId)
    for (const tc of linked) {
      names.add(normalizeTCName(tc.summary))
      names.add((tc.summary ?? '').toLowerCase().trim())
    }
  } catch { /* best-effort */ }
  try {
    const children = await jira.getChildren(parentTicketId)
    for (const child of children) {
      if (child.fields?.issuetype?.name?.toLowerCase() === 'test') {
        names.add(normalizeTCName(child.fields.summary))
      }
    }
  } catch { /* best-effort */ }
  return names
}

// Contenido determinístico de un TC a partir de un test de la matriz.
// `existingLabels` permite actualizar sin perder labels ajenos al CLI.
export function testCaseContent(test, category, existingLabels = []) {
  const categoryLabel = category === 'automated'
    ? TC_CATEGORY_LABELS.AUTOMATED
    : TC_CATEGORY_LABELS.MANUAL
  const { labels: granularityLabels, dropped } = validateGranularityLabels(test.granularity)
  const managed = new Set([
    'harness:ready',
    TC_CATEGORY_LABELS.AUTOMATED,
    TC_CATEGORY_LABELS.MANUAL,
    'harness:retired',
  ])
  const kept = (existingLabels ?? []).filter(label => !managed.has(label))
  const labels = [...new Set([...kept, 'harness:ready', categoryLabel, ...granularityLabels])]

  return {
    summary: `[${category.toUpperCase()}] ${test.name}`,
    description: {
      type: 'doc', version: 1,
      content: [
        { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: 'Steps' }] },
        { type: 'paragraph', content: [{ type: 'text', text: String(test.steps ?? '') }] },
        { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: 'Expected Result' }] },
        { type: 'paragraph', content: [{ type: 'text', text: String(test.expected ?? '') }] },
      ],
    },
    labels,
    droppedGranularity: dropped,
  }
}

export async function createTestCasesFromMatrix(qaMatrix, parentTicketId, featureId, cwd = process.cwd()) {
  const created = []

  const allTests = [
    ...(qaMatrix.automated_tests ?? []).map(t => ({ ...t, category: 'automated' })),
    ...(qaMatrix.manual_tests ?? []).map(t => ({ ...t, category: 'manual' })),
  ]

  // Dedupe: un rerun de `approve tests` no debe duplicar TCs ya creados
  const existingNames = await collectExistingTCNames(parentTicketId)
  const failures = []

  for (const test of allTests) {
    // Misma normalización que el marcado (matchMatrixTcId): creación y
    // marcado usan una sola regla o aparecen duplicados en cada re-run.
    const key = normalizeTCName(test.name)
    if (existingNames.has(key)) {
      console.log(chalk.gray(`  ○ Existe ${test.name} — omitiendo duplicado`))
      continue
    }
    existingNames.add(key) // evita duplicados dentro del mismo run si la matriz repite nombres
    try {
      const { droppedGranularity, ...content } = testCaseContent(test, test.category)
      if (droppedGranularity.length > 0) {
        console.log(chalk.yellow(
          `  ⚠ ${test.name}: granularity descartada (label inválido para Jira): ` +
          `${droppedGranularity.map(v => `"${v}"`).join(', ')} — usa letras/números y _ . - : (sin espacios)`
        ))
      }

      const fields = {
        project: { key: parentTicketId.split('-')[0] },
        issuetype: { name: 'Test' },
        ...content,
      }

      // Los TCs se linkean con "tests", no se anidan con `parent`: el link es
      // la trazabilidad que usa el CLI y evita el 400 de Story/Task/Bug.
      const issue = await jira.createIssue(fields)
      await jira.addIssueLink(issue.key, parentTicketId, 'tests')
      await addTestCase(featureId, issue.key, cwd)
      created.push({ id: issue.key, name: test.name, category: test.category })
      console.log(chalk.green(`  ✓ Created ${issue.key}: ${test.name}`))
    } catch (err) {
      // Un test problemático no debe abortar el resto del batch
      const detail = formatJiraError(err)
      failures.push({ name: test.name, error: detail })
      console.log(chalk.yellow(`  ✗ ${test.name}: ${detail}`))
    }
  }

  if (created.length === 0 && failures.length > 0) {
    throw new Error(failures.map(f => `${f.name}: ${f.error}`).join('; '))
  }
  if (failures.length > 0) {
    console.log(chalk.yellow(`  ⚠ ${failures.length} test(s) no se crearon (ver líneas ✗)`))
  }

  return created
}

// ─── Update test case status ──────────────────────────────────────────────────

export async function updateTestCaseStatus(testCaseId, status, detail = null) {  const transitions = await jira.getTransitions(testCaseId)
  const target = transitions.find(t =>
    t.name.toLowerCase().includes(status.toLowerCase())
  )
  // Hay workflows sin el estado pedido (ej. sin Fail: solo In Progress/Done).
  // Se retorna el resultado para que el llamador reporte con honestidad.
  let transitioned = false
  if (target) {
    await jira.doTransition(testCaseId, target.id)
    transitioned = true
  }
  let commented = false
  if (detail) {
    await jira.addComment(testCaseId, detail)
    commented = true
  }
  return { transitioned, commented }
}

// ─── Marcar automático validado (puro + efecto) ──────────────────────────────
// Solo automáticos: la máquina los juzga, el humano jamás los marca. Mapea
// nombre de matriz → TC en Jira (creados primero, linkeados después) y elige
// los que pasan (todos si el run salió verde). Marca Pass con fallback Done,
// siempre con comentario de evidencia; sin transición disponible no se marca.

// Puras y testeadas:
export function matchMatrixTcId(matrixName, createdTCs, linkedTcs) {
  const key = normalizeTCName(matrixName)
  if (!key) return null
  const hit = (createdTCs ?? []).find(t => normalizeTCName(t.name) === key)
    ?? (linkedTcs ?? []).find(t => normalizeTCName(t.summary ?? t.name) === key)
  return hit?.id ?? null
}

// Anota la matriz con el ID real de cada TC creado/linkeado. Puro: no toca
// disco. Gate 1 la persiste; el programador lee los IDs desde qa_matrix.json.
export function annotateMatrixWithTestCaseIds(qaMatrix, createdTCs = [], linkedTCs = []) {
  // Proyecta siempre el estado actual: si un ID viejo ya no tiene link, se
  // limpia y el gate lo reporta como missing (no se fosiliza un ID muerto).
  const annotate = (tests) => (tests ?? []).map(test => {
    const id = matchMatrixTcId(test?.name, createdTCs, linkedTCs)
    return id ? { ...test, jira_test_case_id: id } : { ...test, jira_test_case_id: '' }
  })
  const matrix = {
    ...qaMatrix,
    automated_tests: annotate(qaMatrix?.automated_tests),
    manual_tests: annotate(qaMatrix?.manual_tests),
  }
  const missing = [...matrix.automated_tests, ...matrix.manual_tests]
    .filter(t => !t.jira_test_case_id)
    .map(t => t.name)
  return { matrix, missing }
}

// Un verde global no identifica qué test pasó. Solo se marca un automatizado
// cuando su nombre aparece en la evidencia. `trustGlobal` es una decisión
// explícita para proyectos que aceptan que el comando global cubre la matriz.
export function selectPassedAutomated(automatedNames, passedNames, overallGreen, { trustGlobal = false } = {}) {
  if (overallGreen && trustGlobal) return [...(automatedNames ?? [])]
  const have = new Set((passedNames ?? []).map(n => normalizeTCName(n)))
  return (automatedNames ?? []).filter(n => have.has(normalizeTCName(n)))
}

// Efecto: marca cada nombre con evidencia. Retorna id → estado aplicado|null.
export async function markAutomatedValidated(matrixAutomated, { createdTCs, linkedTcs, passedNames, overallGreen, detail, trustGlobal = false }) {
  const toMark = selectPassedAutomated(
    (matrixAutomated ?? []).map(t => t.name), passedNames, overallGreen, { trustGlobal })
  const result = {}
  for (const name of toMark) {
    const id = matchMatrixTcId(name, createdTCs, linkedTcs)
    if (!id) { result[name] = null; continue }
    result[name] = await markTcValidated(id, detail).catch(() => ({ status: null }))
  }
  return result
}

// Un solo TC: intenta múltiples transiciones en orden. Honesto si no hay.
export async function markTcValidated(tcId, detail) {
  for (const target of TRANSITION_TARGETS) {
    const result = await updateTestCaseStatus(tcId, target, detail).catch(() => ({ transitioned: false }))
    if (result.transitioned) return { status: target }
  }
  return { status: null }
}

// ─── Get linked test cases ────────────────────────────────────────────────────

export async function getLinkedTestCases(ticketId) {
  const links = await jira.getLinkedIssues(ticketId)
  const testLinks = links.filter(l =>
    l.type?.name?.toLowerCase() === 'tests' ||
    l.inwardIssue?.fields?.issuetype?.name?.toLowerCase() === 'test'
  )
  const testCases = await Promise.all(
    testLinks.map(async l => {
      const tc = await jira.getTicket(l.inwardIssue?.key ?? l.outwardIssue?.key)
      return {
        id: tc.key,
        summary: tc.fields.summary,
        description: tc.fields.description,
        status: tc.fields.status.name,
        labels: tc.fields.labels ?? [],
        isAutomated: (tc.fields.labels ?? []).includes(TC_CATEGORY_LABELS.AUTOMATED),
        isManual: (tc.fields.labels ?? []).includes(TC_CATEGORY_LABELS.MANUAL),
      }
    })
  )
  // Un TC puede aparecer por más de un link: deduplicar por id evita tratarlo
  // como huérfano de sí mismo en la reconciliación.
  return [...new Map(testCases.map(tc => [tc.id, tc])).values()]
}

// ─── Validate all test cases passed ──────────────────────────────────────────

export async function validateAllTestCasesPassed(ticketId) {
  const testCases = await getLinkedTestCases(ticketId)

  if (testCases.length === 0) {
    return { canMerge: true, pending: [], total: 0 }
  }

  const pending = testCases.filter(tc => !PASS_STATUSES.includes(tc.status))

  return {
    canMerge: pending.length === 0,
    pending,
    total: testCases.length,
    passed: testCases.length - pending.length,
  }
}

// ─── Display blocked merge ────────────────────────────────────────────────────

export function displayBlockedMerge(validation) {
  console.log(chalk.red('\n✗ Merge bloqueado. Test cases pendientes:\n'))
  for (const tc of validation.pending) {
    const type = tc.isAutomated ? '[AUTOMATED]' : '[MANUAL]   '
    console.log(chalk.red(`  ${type} ${tc.id} ${tc.summary} → ${tc.status}`))
  }
  console.log(chalk.yellow('\nResuelve todos los test cases antes de continuar.\n'))
}
