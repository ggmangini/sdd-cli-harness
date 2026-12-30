import { createHash } from 'crypto'
import { rm } from 'fs/promises'
import fsExtra from 'fs-extra'
import { join } from 'path'
import * as jira from './client.js'
import { removeTestCase, readList, writeList } from '../state/featureList.js'
import { setGate, readTicketState } from '../state/ticketState.js'
import {
  matrixTestHashes,
  matrixCriteriaHash,
  matrixExecutionHash,
  MATRIX_CONTRACT_VERSION,
} from '../qa/matrixDelta.js'
import { TC_CATEGORY_LABELS } from './labels.js'
import {
  normalizeTCName,
  testCaseContent,
  createTestCasesFromMatrix,
  getLinkedTestCases,
  annotateMatrixWithTestCaseIds,
} from './testCases.js'

// ─── Ciclo de vida matriz ↔ TCs ──────────────────────────────────────────────
// La matriz es la fuente de verdad. Los TCs de Jira son una proyección que el
// CLI crea, actualiza y retira. Puro salvo las funciones marcadas como efecto.

const MANAGED_LABELS = new Set([
  'harness:ready',
  TC_CATEGORY_LABELS.AUTOMATED,
  TC_CATEGORY_LABELS.MANUAL,
  'harness:retired',
])

export function matrixEntries(qaMatrix = {}) {
  return [
    ...(qaMatrix.automated_tests ?? []).map(test => ({ test, category: 'automated' })),
    ...(qaMatrix.manual_tests ?? []).map(test => ({ test, category: 'manual' })),
  ]
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable)
  if (value && typeof value === 'object') {
    return Object.keys(value).sort().reduce((out, key) => {
      out[key] = stable(value[key])
      return out
    }, {})
  }
  return value
}

function canonicalChecks(test) {
  const list = Array.isArray(test?.checks) ? test.checks : []
  const normalized = list
    .map(entry => typeof entry === 'string'
      ? entry.trim()
      : String(entry?.command ?? '').trim())
    .filter(Boolean)
    .sort()
  if (normalized.length > 0) return normalized
  const single = String(test?.check ?? '').trim()
  return single ? [single] : []
}

function canonicalTest(test, category, { legacy = false } = {}) {
  const out = {
    category,
    name: String(test?.name ?? ''),
    steps: String(test?.steps ?? ''),
    expected: String(test?.expected ?? ''),
    granularity: [...(test?.granularity ?? [])].map(String).sort(),
    artifact: String(test?.artifact ?? ''),
    covers: (Array.isArray(test?.covers)
      ? test.covers
      : String(test?.covers ?? '').split(/[,\s]+/)).map(String).filter(Boolean).sort(),
    ui: test?.ui === true,
    check: String(test?.check ?? ''),
    checks: canonicalChecks(test),
  }
  if (legacy) out.description = String(test?.description ?? '')
  return out
}

// Huella de la matriz aprobada. Incluye check porque el humano aprueba también
// los comandos que Gate 2 ejecutará con sus privilegios.
export function matrixHash(qaMatrix = {}, { legacy = false } = {}) {
  const canonical = {
    automated: (qaMatrix.automated_tests ?? [])
      .map(test => canonicalTest(test, 'automated', { legacy }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    manual: (qaMatrix.manual_tests ?? [])
      .map(test => canonicalTest(test, 'manual', { legacy }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    n8n: (qaMatrix.n8n_workflows ?? [])
      .map(w => stable({
        workflow_id: w.workflow_id,
        trigger_payload: w.trigger_payload ?? {},
        expected: w.expected ?? {},
      }))
      .sort((a, b) => String(a.workflow_id).localeCompare(String(b.workflow_id))),
  }
  return createHash('sha256').update(JSON.stringify(stable(canonical))).digest('hex')
}

export function isHarnessManaged(tc) {
  const labels = tc?.labels ?? []
  return labels.includes('harness:ready') &&
    (labels.includes(TC_CATEGORY_LABELS.AUTOMATED) || labels.includes(TC_CATEGORY_LABELS.MANUAL))
}

function adfText(node) {
  if (!node) return ''
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(adfText).join(' ')
  if (node.text) return node.text
  if (node.content) return node.content.map(adfText).join(' ')
  return ''
}

function normalizeText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function needsUpdate(tc, fields) {
  if (String(tc.summary ?? '').trim() !== fields.summary.trim()) return true
  if (normalizeText(adfText(tc.description)) !== normalizeText(adfText(fields.description))) return true

  const current = new Set(tc.labels ?? [])
  for (const label of fields.labels) {
    if (!current.has(label)) return true
  }
  if (current.has('harness:retired')) return true
  if (fields.labels.includes(TC_CATEGORY_LABELS.AUTOMATED) && current.has(TC_CATEGORY_LABELS.MANUAL)) return true
  if (fields.labels.includes(TC_CATEGORY_LABELS.MANUAL) && current.has(TC_CATEGORY_LABELS.AUTOMATED)) return true
  return false
}

// Plan puro: qué crear, actualizar y retirar para que los TCs reflejen la matriz.
export function reconcileTestCases(qaMatrix = {}, linkedTCs = []) {
  // Deduplicar por id: un mismo TC puede venir por link duplicado.
  const linked = [...new Map((linkedTCs ?? []).map(tc => [tc.id, tc])).values()]
  const used = new Set()
  const create = []
  const update = []
  const active = []
  const missing = []

  for (const entry of matrixEntries(qaMatrix)) {
    const key = normalizeTCName(entry.test?.name)
    const match = linked.find(tc => !used.has(tc.id) && normalizeTCName(tc.summary) === key)
    if (!match) {
      create.push(entry)
      missing.push(entry.test?.name ?? '?')
      continue
    }
    used.add(match.id)
    active.push(match)
    const { droppedGranularity, ...fields } = testCaseContent(
      entry.test, entry.category, match.labels ?? []
    )
    if (needsUpdate(match, fields)) {
      update.push({ ...entry, tc: match, fields })
    }
  }

  const orphans = linked.filter(tc => !used.has(tc.id))
  const retire = orphans.filter(isHarnessManaged)
  const manualOrphans = orphans.filter(tc => !isHarnessManaged(tc))

  return { create, update, retire, manualOrphans, active, orphans, missing }
}

export function formatReconciliationPlan(plan) {
  const lines = []
  if (plan.create.length > 0) {
    lines.push(`  Crear: ${plan.create.map(e => `"${e.test.name}"`).join(', ')}`)
  }
  if (plan.update.length > 0) {
    lines.push(`  Actualizar: ${plan.update.map(e => `${e.tc.id} "${e.test.name}"`).join(', ')}`)
  }
  if (plan.retire.length > 0) {
    lines.push(`  Retirar: ${plan.retire.map(tc => `${tc.id} ${tc.summary}`).join(', ')}`)
  }
  if (plan.manualOrphans.length > 0) {
    lines.push(`  Manuales fuera de matriz (no se tocan): ${plan.manualOrphans.map(tc => `${tc.id} ${tc.summary}`).join(', ')}`)
  }
  return lines
}

async function retireTestCase(tc, { parentTicketId, featureId, cwd, reason }) {
  const errors = []
  let unlinked = 0

  try {
    const links = await jira.getLinkedIssues(parentTicketId)
    const targets = links.filter(link =>
      (link.inwardIssue?.key === tc.id || link.outwardIssue?.key === tc.id) &&
      (link.type?.name?.toLowerCase() === 'tests' ||
       link.inwardIssue?.fields?.issuetype?.name?.toLowerCase() === 'test')
    )
    for (const link of targets) {
      if (!link.id) {
        errors.push(`link sin id para ${tc.id}`)
        continue
      }
      try {
        await jira.deleteIssueLink(link.id)
        unlinked++
      } catch (err) {
        errors.push(`no se pudo deslinkear ${tc.id}: ${err.message}`)
      }
    }
  } catch (err) {
    errors.push(`no se pudieron leer links de ${parentTicketId}: ${err.message}`)
  }

  const labels = [...new Set([...(tc.labels ?? []), 'harness:retired'])]
  try {
    await jira.updateIssue(tc.id, { labels })
  } catch (err) {
    errors.push(`no se pudo etiquetar ${tc.id}: ${err.message}`)
  }

  try {
    await jira.addComment(tc.id, reason)
  } catch (err) {
    errors.push(`no se pudo comentar ${tc.id}: ${err.message}`)
  }

  try {
    await removeTestCase(featureId, tc.id, cwd)
  } catch (err) {
    errors.push(`no se pudo quitar ${tc.id} de feature_list: ${err.message}`)
  }

  return { id: tc.id, summary: tc.summary, unlinked, errors }
}

// Efecto: aplica el plan contra Jira y devuelve la matriz anotada con IDs.
export async function applyReconciliation(plan, { matrix, parentTicketId, featureId, cwd = process.cwd() }) {
  const created = []
  if (plan.create.length > 0) {
    const createMatrix = {
      automated_tests: plan.create.filter(e => e.category === 'automated').map(e => e.test),
      manual_tests: plan.create.filter(e => e.category === 'manual').map(e => e.test),
    }
    created.push(...await createTestCasesFromMatrix(createMatrix, parentTicketId, featureId, cwd))
  }

  const updated = []
  for (const entry of plan.update) {
    await jira.updateIssue(entry.tc.id, entry.fields)
    updated.push(entry.tc.id)
  }

  const retired = []
  for (const tc of plan.retire) {
    retired.push(await retireTestCase(tc, {
      parentTicketId,
      featureId,
      cwd,
      reason: `[harness] TC retirado: ya no está en qa_matrix.json (${new Date().toISOString().slice(0, 10)})`,
    }))
  }

  const linked = await getLinkedTestCases(parentTicketId)
  const { matrix: annotated, missing } = annotateMatrixWithTestCaseIds(matrix, created, linked)

  return { created, updated, retired, manualOrphans: plan.manualOrphans, matrix: annotated, missing }
}

// ─── Aprobación de la matriz ─────────────────────────────────────────────────
// La aprobación es un artefacto del ticket: `progress/<ticket>/qa_approval.json`.
// No vive en `feature_list.json` (proyección local) ni en un sidecar global.
// Un merge/rebase de feature_list no puede invalidar ni perder la aprobación.

const { pathExists, readFile, writeFile, ensureDir, rename, remove } = fsExtra

export function qaApprovalPath(featureId, cwd = process.cwd()) {
  return join(cwd, 'progress', featureId, 'qa_approval.json')
}

async function atomicWriteJson(file, data) {
  await ensureDir(join(file, '..'))
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  await writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8')
  try {
    await rename(tmp, file)
  } catch {
    await remove(file).catch(() => {})
    await rename(tmp, file)
  }
}

export async function readMatrixApproval(featureId, cwd = process.cwd()) {
  const sidecar = qaApprovalPath(featureId, cwd)
  if (await pathExists(sidecar)) {
    try {
      const parsed = JSON.parse((await readFile(sidecar, 'utf8')).replace(/^\uFEFF/, ''))
      if (parsed && typeof parsed === 'object') return parsed
    } catch { /* cae al legado */ }
  }
  // Compatibilidad: proyectos anteriores guardaban la aprobación en
  // feature_list.json. Se lee, pero la próxima escritura la migra al sidecar.
  try {
    const features = await readList(cwd)
    const feature = features.find(f => f.jira_id === featureId)
    return feature?.qa_approval ?? null
  } catch {
    return null
  }
}

export async function writeMatrixApproval(featureId, qaMatrix, cwd = process.cwd(), extra = {}) {
  const data = {
    feature: featureId,
    hash_version: MATRIX_CONTRACT_VERSION,
    hash: matrixHash(qaMatrix),
    criteria_hash: matrixCriteriaHash(qaMatrix),
    execution_hash: matrixExecutionHash(qaMatrix),
    approved_at: new Date().toISOString(),
    approved_by: process.env.USER ?? process.env.USERNAME ?? 'unknown',
    counts: {
      automated: qaMatrix?.automated_tests?.length ?? 0,
      manual: qaMatrix?.manual_tests?.length ?? 0,
    },
    tests: matrixTestHashes(qaMatrix),
    ...extra,
  }
  await atomicWriteJson(qaApprovalPath(featureId, cwd), data)

  // El estado del ticket también registra el gate (fuente autoritativa).
  await setGate(featureId, 'qa', {
    status: 'approved',
    matrix_hash: data.hash,
    approved_at: data.approved_at,
    approved_by: data.approved_by,
    counts: data.counts,
    ...(extra?.exemption ? { exemption: extra.exemption } : {}),
  }, cwd).catch(() => {})

  // La proyección local deja de cargar la aprobación: si feature_list choca
  // en un merge, no se pierde nada. Se conserva el resto de la entrada.
  try {
    const features = await readList(cwd)
    const index = features.findIndex(f => f.jira_id === featureId)
    if (index !== -1 && features[index].qa_approval !== undefined) {
      const next = { ...features[index] }
      delete next.qa_approval
      features[index] = next
      await writeList(features, cwd)
    }
  } catch { /* sin feature_list: el sidecar ya es suficiente */ }

  // Limpia el sidecar legado si quedó de versiones anteriores.
  await rm(join(cwd, 'progress', featureId, 'qa_matrix.approved.json'), { force: true }).catch(() => {})
  return data
}

// ─── Estado de la aprobación frente a la matriz actual ────────────────────────
// Distingue tres situaciones que antes se colapsaban en "la matriz cambió":
//   valid   → el sidecar coincide con el hash recalculado
//   changed → hay registro y NO coincide (el humano debe re-aprobar)
//   missing → no hay sidecar ni legado (clon nuevo, merge, sidecar no
//             commiteado). Se intenta reconstruir desde state.json; si el
//             hash aprobado coincide, se auto-cura en vez de pedir de nuevo
//             una aprobación que el humano ya dio.
// Reportar "cambió" cuando en realidad no hay registro es un falso positivo
// que invalida aprobaciones humanas sin que nadie haya tocado la matriz.

export async function resolveMatrixApproval(featureId, qaMatrix, cwd = process.cwd()) {
  const currentHash = matrixHash(qaMatrix)
  const currentCriteriaHash = matrixCriteriaHash(qaMatrix)
  const currentExecutionHash = matrixExecutionHash(qaMatrix)
  const approval = await readMatrixApproval(featureId, cwd)

  if (approval && approval.hash === currentHash) {
    return { status: 'valid', approval, currentHash, currentCriteriaHash, currentExecutionHash, healed: false }
  }
  // Compatibilidad v1: approvals anteriores a la separación de anotaciones
  // (description) siguen vigentes si su hash legacy coincide. No se reabren
  // tickets/reviews cerrados por el upgrade.
  if (approval && approval.hash_version !== MATRIX_CONTRACT_VERSION) {
    const legacyHash = matrixHash(qaMatrix, { legacy: true })
    const legacyCriteriaHash = matrixCriteriaHash(qaMatrix, { legacy: true })
    if (approval.hash === legacyHash) {
      return {
        status: 'valid',
        approval,
        currentHash: legacyHash,
        currentCriteriaHash: legacyCriteriaHash,
        currentExecutionHash,
        legacy: true,
        healed: false,
      }
    }
    if (approval?.criteria_hash && approval.criteria_hash === legacyCriteriaHash &&
      approval.execution_hash !== currentExecutionHash) {
      return {
        status: 'execution_changed',
        approval,
        currentHash: legacyHash,
        currentCriteriaHash: legacyCriteriaHash,
        currentExecutionHash,
        legacy: true,
        healed: false,
      }
    }
  }
  if (approval?.criteria_hash && approval.criteria_hash === currentCriteriaHash &&
    approval.execution_hash !== currentExecutionHash) {
    return {
      status: 'execution_changed',
      approval,
      currentHash,
      currentCriteriaHash,
      currentExecutionHash,
      healed: false,
    }
  }
  if (approval) {
    return { status: 'changed', approval, currentHash, currentCriteriaHash, currentExecutionHash, healed: false }
  }

  let recorded = null
  try {
    const state = await readTicketState(featureId, cwd)
    recorded = state?.gates?.qa?.matrix_hash ?? null
  } catch { /* sin estado legible: se reporta como faltante */ }

  if (recorded && (recorded === currentHash || recorded === matrixHash(qaMatrix, { legacy: true }))) {
    const healed = await writeMatrixApproval(featureId, qaMatrix, cwd, { healed: true })
    return { status: 'valid', approval: healed, currentHash, healed: true }
  }

  return { status: 'missing', approval: null, currentHash, recorded, healed: false }
}
