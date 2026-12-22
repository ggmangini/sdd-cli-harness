import * as jira from './client.js'
import { PASS_STATUSES } from './testCases.js'
import fsExtra from 'fs-extra'
const { readFile, pathExists, remove } = fsExtra
import { join } from 'path'

const para = (text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })
const h = (text) => ({ type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text }] })

// ─── Builder puro del Bug (testeable sin red) ────────────────────────────────

export function buildFailureBugFields({ parentId, tcId, tcSummary, reason, steps = '', expected = '', actual = '', environment = '' }) {
  const short = (reason ?? 'fallo reportado').slice(0, 80)
  return {
    project:   { key: parentId.split('-')[0] },
    issuetype: { name: 'Bug' },
    summary:   `[harness:fail] ${tcId} — ${short}`,
    description: {
      type: 'doc', version: 1,
      content: [
        para(`Test case: ${tcId} — ${tcSummary ?? ''}`),
        h('Pasos'),        para(steps || 'Ver test case en Jira.'),
        h('Esperado'),     para(expected || 'Ver test case en Jira.'),
        h('Actual'),       para(actual || reason),
        h('Entorno'),      para(environment || 'No especificado.'),
        h('Origen'),       para(`Padre: ${parentId}. Registrado con harness fail.`),
      ],
    },
    labels: ['harness:ready', 'harness:dev'],
  }
}

// ─── Crear Bug + links de trazabilidad ───────────────────────────────────────

export async function createFailureBug({ parentId, tcId, tcSummary, evidence = {} }) {
  const fields = buildFailureBugFields({ parentId, tcId, tcSummary, ...evidence })
  const bug = await jira.createIssue(fields)
  // Trazabilidad bug↔TC y bug↔padre (best-effort por link)
  await jira.addIssueLink(bug.key, tcId, 'Relates').catch(() => {})
  await jira.addIssueLink(bug.key, parentId, 'Relates').catch(() => {})
  return bug.key
}

// ─── Localizar padre por TC (puro) ───────────────────────────────────────────

export function findParentOfTestCase(features, tcId) {
  const f = (features ?? []).find(f => (f.test_cases ?? []).includes(tcId))
  return f?.jira_id ?? null
}

// ─── Bug de un registro fail existente (puro, para idempotencia) ─────────────

export function parseFailRecordBug(markdown) {
  const m = (markdown ?? '').match(/^- \*\*Bug:\*\* (\S+)/m)
  return m?.[1] ?? null
}

// ─── Bugs abiertos que trackean un TC hoy en Jira ────────────────────────────
// Fuente de verdad antes de crear: links del TC → tickets Bug no-Done.
// Puro el filtro; el fetch vive en findOpenBugsForTestCase.
export function filterOpenBugs(tickets) {
  return (tickets ?? [])
    .filter(t => (t.fields?.issuetype?.name ?? '').toLowerCase() === 'bug' &&
      !PASS_STATUSES.includes(t.fields?.status?.name ?? ''))
    .map(t => t.key)
    .filter(Boolean)
}

export async function findOpenBugsForTestCase(tcId) {
  const tc = await jira.getTicket(tcId) // 404 si el TC fue borrado: el llamador aborta
  const links = tc.fields?.issuelinks ?? []
  const keys = [...new Set(
    links.flatMap(l => [l.inwardIssue?.key, l.outwardIssue?.key]).filter(Boolean)
  )]
  const tickets = await Promise.all(keys.map(k => jira.getTicket(k).catch(() => null)))
  return filterOpenBugs(tickets.filter(Boolean))
}

// ─── Decisión de reuso (pura): Jira manda, lo local es caché ────────────────
// - Bugs abiertos linkeados HOY al TC ⇒ reutilizar el primero (gana a todo).
// - Sin registro ⇒ crear.
// - Previo Done ⇒ crear (recurrencia genuina).
// - Previo BORRADO en Jira ⇒ crear (el registro local quedó huérfano).
// - Previo abierto ⇒ reutilizar (un bug abierto por TC).
// - Estado desconocido (red caída) ⇒ abortar: adivinar rompe determinismo.
export function resolveBugReuse({ recordBug, recordBugDone, recordBugDeleted, jiraOpenBugs = [] }) {
  if (jiraOpenBugs.length > 0) {
    return { action: 'reuse', bugKey: jiraOpenBugs[0], source: 'jira', extra: jiraOpenBugs.slice(1) }
  }
  if (!recordBug) return { action: 'create' }
  if (recordBugDeleted === true) return { action: 'create', reason: 'deleted' }
  if (recordBugDone === true) return { action: 'create', reason: 'done' }
  if (recordBugDone === false) return { action: 'reuse', bugKey: recordBug, source: 'record' }
  return { action: 'abort', message: `No se pudo verificar ${recordBug} en Jira — verifica conexión o limpia el registro` }
}

// ─── Actualizar línea Bug del registro (pura) ────────────────────────────────
// Al crear nuevo con registro previo, la cabecera debe apuntar al nuevo;
// si no, el próximo re-run seguiría parseando el viejo.
export function updateFailRecordBug(markdown, newBug) {
  if (/^- \*\*Bug:\*\* \S+/m.test(markdown ?? '')) {
    return markdown.replace(/^- \*\*Bug:\*\* \S+/m, `- **Bug:** ${newBug}`)
  }
  return markdown ?? ''
}

// ─── Veredicto de review del fix (puro) ──────────────────────────────────────
// Solo approved === true cierra. Todo lo demás (false, ausente, ilegible)
// es "no aprobado": se regresa al programador, nunca se da por hecho.
export function reviewBugfixVerdict(review) {
  if (!review || typeof review !== 'object' || Array.isArray(review)) return null
  return {
    approved: review.approved === true,
    findings: Array.isArray(review.findings) ? review.findings : [],
  }
}

// ─── Draft de evidencia para modo no-interactivo (puro) ─────────────────────
// Sin TTY no hay prompts: el agente escribe progress/fail_<TC>.draft.json y
// corre `harness fail <TC>` pelado. Cero flags nuevos.
export function validateFailDraft(draft) {
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) {
    throw new Error('Draft inválido: se esperaba objeto JSON')
  }
  const reason = (draft.reason ?? '').toString().trim()
  if (!reason) throw new Error('Draft inválido: falta "reason" (string no vacío)')
  return {
    reason,
    actual:      (draft.actual ?? reason).toString().trim() || reason,
    environment: (draft.environment ?? '').toString().trim(),
    proceed:     draft.proceed === true,
  }
}

export async function readFailDraft(tcId, cwd = process.cwd()) {
  // El draft vive en la carpeta del ticket: progress/<T>/fails/<TC>.draft.json
  // (legado plano como fallback). Se consume al leer.
  const { findFailDraft } = await import('../state/progress.js')
  const found = await findFailDraft(tcId, cwd)
  if (!found) {
    throw new Error(
      `Sin menú interactivo no hay prompts: escribe progress/<TICKET>/fails/${tcId}.draft.json ` +
      `con {"reason": "...", "actual": "...", "environment": "..."} y re-corre`
    )
  }
  const evidence = validateFailDraft(JSON.parse(await readFile(found.draftPath, 'utf8')))
  await remove(found.draftPath) // consumido: no reusar draft viejo por accidente
  return evidence
}
