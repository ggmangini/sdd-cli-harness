import fsExtra from 'fs-extra'
const { readFile, writeFile, pathExists } = fsExtra
import { join } from 'path'
import { FeatureListSchema } from '../config/schema.js'

const FEATURE_LIST_FILE = 'feature_list.json'

// ─── Valid transitions ───────────────────────────────────────────────────────

const VALID_TRANSITIONS = {
  // pending/spec_ready → blocked: rechazo arquitectural pre-implementación
  // (start rechaza el diff y bloquea antes de que exista in_progress)
  pending:    ['discovering', 'spec_ready', 'blocked'],
  discovering:['spec_ready', 'paused', 'blocked'],
  spec_ready: ['in_progress', 'blocked'],
  in_progress:['done', 'paused', 'blocked'],
  // paused → blocked: un TC puede fallar mientras el feature está estacionado
  paused:     ['in_progress', 'blocked'],
  blocked:    ['in_progress'],
  done:       [],
}

// ─── Read / Write ────────────────────────────────────────────────────────────

export async function readList(cwd = process.cwd()) {
  const filePath = join(cwd, FEATURE_LIST_FILE)
  if (!await pathExists(filePath)) return []
  const text = (await readFile(filePath, 'utf8')).replace(/^\uFEFF/, '')
  let raw
  try {
    raw = JSON.parse(text)
  } catch (err) {
    // Nunca reventar con SyntaxError crudo (caso real: marcadores de merge
    // de un stash pop en conflicto). Backup + error accionable.
    const bak = join(cwd, `${FEATURE_LIST_FILE}.corrupt-${Date.now()}.bak`)
    await writeFile(bak, text, 'utf8').catch(() => {})
    const markers = /^(<{7}|={7}|>{7})/m.test(text)
    throw new Error(
      `${FEATURE_LIST_FILE} ilegible (${err.message}). Backup en ${bak}.` +
      (markers
        ? ' Contiene marcadores de conflicto (<<<<<<<) de un merge/stash sin resolver: resuélvelos y re-corre.'
        : ' Revísalo contra el backup y re-corre.')
    )
  }
  const result = FeatureListSchema.safeParse(raw)
  if (!result.success) throw new Error(`feature_list.json is corrupted: ${result.error.message}`)
  return result.data
}

export async function writeList(features, cwd = process.cwd()) {
  const filePath = join(cwd, FEATURE_LIST_FILE)
  await writeFile(filePath, JSON.stringify(features, null, 2) + '\n', 'utf8')
}

// ─── Get active feature ──────────────────────────────────────────────────────

export async function getActive(cwd = process.cwd(), { includePaused = false } = {}) {
  const features = await readList(cwd)

  // Solo un in_progress permitido (corrupción de datos si hay más)
  const inProgressList = features.filter(f => f.status === 'in_progress')
  if (inProgressList.length > 1) {
    throw new Error(
      `Data corruption: ${inProgressList.length} features in in_progress simultaneously.\n` +
      `Check feature_list.json: ${inProgressList.map(f => f.jira_id).join(', ')}`
    )
  }

  // Si hay uno in_progress, es el activo
  if (inProgressList.length === 1) return inProgressList[0]

  // Discovery en curso: es el ticket activo aunque todavía no tenga specs.
  const discoveringList = features.filter(f => f.status === 'discovering')
  if (discoveringList.length > 0) return discoveringList[discoveringList.length - 1]

  // Sin in_progress, retornar el último spec_ready (Gate 1 opera sobre spec_ready:
  // post-discovery deja el feature en spec_ready y approve docs lo mueve a in_progress)
  const specReadyList = features.filter(f => f.status === 'spec_ready')
  if (specReadyList.length > 0) return specReadyList[specReadyList.length - 1]

  // `paused` NO es un ticket activo: devolverlo por default hacía que hooks y
  // guards (doctor/contexto de branch) operaran sobre un ticket ajeno en pausa.
  if (includePaused) {
    const pausedList = features.filter(f => f.status === 'paused')
    return pausedList.length > 0 ? pausedList[pausedList.length - 1] : null
  }
  return null
}

// ─── Transition state ────────────────────────────────────────────────────────

export async function transition(featureId, newStatus, cwd = process.cwd()) {
  const features = await readList(cwd)
  const idx = features.findIndex(f => f.id === featureId || f.jira_id === featureId)

  if (idx === -1) {
    throw new Error(`Feature not found: ${featureId}`)
  }

  const feature = features[idx]
  const allowed = VALID_TRANSITIONS[feature.status] ?? []

  if (!allowed.includes(newStatus)) {
    throw new Error(
      `Invalid transition: ${feature.status} → ${newStatus}\n` +
      `Allowed from ${feature.status}: ${allowed.length ? allowed.join(', ') : 'none (terminal state)'}`
    )
  }

  // Solo bloquear si hay otro feature en in_progress (no paused — pause existe para cambiar de ticket)
  if (newStatus === 'in_progress') {
    const allFeatures = await readList(cwd)
    const alreadyActive = allFeatures.find(
      f => ['in_progress', 'discovering'].includes(f.status) && f.id !== feature.id
    )
    if (alreadyActive) {
      throw new Error(
        `Cannot start ${featureId}: ${alreadyActive.jira_id} is currently ${alreadyActive.status}.\n` +
        `Run ${'harness pause'} or complete it first.`
      )
    }
  }

  features[idx] = { ...feature, status: newStatus }
  await writeList(features, cwd)
  return features[idx]
}

// Re-correr `fail` sobre un feature ya bloqueado por el mismo bug no debe
// fallar (blocked→blocked es inválido): se detecta y se continúa.
export function shouldSkipBlock(feature, bugKey) {
  return feature?.status === 'blocked' && feature?.jira_bug_id === bugKey
}

// ─── Block feature ───────────────────────────────────────────────────────────

export async function blockFeature(featureId, reason, jiraBugId = null, cwd = process.cwd()) {
  const features = await readList(cwd)
  const idx = features.findIndex(f => f.id === featureId || f.jira_id === featureId)
  if (idx === -1) throw new Error(`Feature not found: ${featureId}`)

  // Ya bloqueado: no hay transición que hacer (blocked→blocked es inválido),
  // solo se re-apuntan motivo+bug al loop activo. Sin esto, re-correr `fail`
  // con bug distinto al registrado moría aquí (caso PRYE9Q2-221 → -222).
  if (features[idx].status === 'blocked') {
    features[idx] = {
      ...features[idx],
      blocked_reason: reason,
      jira_bug_id: jiraBugId,
    }
    await writeList(features, cwd)
    return features[idx]
  }

  // Respetar la máquina de estados (antes escribía blocked desde cualquier
  // estado, incluso done): p. ej. paused debe resumirse antes de bloquear.
  const allowed = VALID_TRANSITIONS[features[idx].status] ?? []
  if (!allowed.includes('blocked')) {
    throw new Error(
      `Invalid transition: ${features[idx].status} → blocked\n` +
      `Allowed from ${features[idx].status}: ${allowed.length ? allowed.join(', ') : 'none (terminal state)'}`
    )
  }

  features[idx] = {
    ...features[idx],
    status: 'blocked',
    blocked_reason: reason,
    jira_bug_id: jiraBugId,
  }
  await writeList(features, cwd)
  return features[idx]
}

// ─── Unblock feature ─────────────────────────────────────────────────────────

export async function unblockFeature(featureId, cwd = process.cwd()) {
  const features = await readList(cwd)
  const idx = features.findIndex(f => f.id === featureId || f.jira_id === featureId)
  if (idx === -1) throw new Error(`Feature not found: ${featureId}`)
  if (features[idx].status !== 'blocked') {
    throw new Error(`Feature ${featureId} is not blocked (current: ${features[idx].status})`)
  }
  features[idx] = { ...features[idx], status: 'in_progress', blocked_reason: null, jira_bug_id: null }
  await writeList(features, cwd)
  return features[idx]
}

// ─── Pause feature ───────────────────────────────────────────────────────────

export async function pauseFeature(featureId, cwd = process.cwd()) {
  return transition(featureId, 'paused', cwd)
}

// ─── Resume feature ──────────────────────────────────────────────────────────

export async function resumeFeature(featureId, cwd = process.cwd()) {
  return transition(featureId, 'in_progress', cwd)
}

// ─── Get by Jira ID ──────────────────────────────────────────────────────────

export async function getByJiraId(jiraId, cwd = process.cwd()) {
  const features = await readList(cwd)
  return features.find(f => f.jira_id === jiraId) ?? null
}

// ─── Upsert feature ──────────────────────────────────────────────────────────

export async function upsertFeature(featureData, cwd = process.cwd()) {
  const features = await readList(cwd)
  const idx = features.findIndex(f => f.jira_id === featureData.jira_id)
  if (idx === -1) {
    features.push(featureData)
  } else {
    // Preservar campos de estado gestionados por la máquina de estados
    // Solo actualizar metadata que viene de Jira
    features[idx] = {
      ...features[idx],
      ...featureData,
      // Estado y progreso: NO sobrescribir si ya existen — los gestiona transition()
      status:          features[idx].status,
      discovery_done:  features[idx].discovery_done,
      blocked_reason:  features[idx].blocked_reason,
      jira_bug_id:     features[idx].jira_bug_id,
      test_cases:      features[idx].test_cases,
    }
  }
  await writeList(features, cwd)
}

// ─── Mark discovery done ─────────────────────────────────────────────────────

export async function markDiscoveryDone(featureId, cwd = process.cwd()) {
  const features = await readList(cwd)
  const idx = features.findIndex(f => f.id === featureId || f.jira_id === featureId)
  if (idx === -1) throw new Error(`Feature not found: ${featureId}`)
  features[idx] = { ...features[idx], discovery_done: true }
  await writeList(features, cwd)
}

// ─── Add test case ID ─────────────────────────────────────────────────────────

export async function addTestCase(featureId, testCaseId, cwd = process.cwd()) {
  const features = await readList(cwd)
  const idx = features.findIndex(f => f.id === featureId || f.jira_id === featureId)
  if (idx === -1) throw new Error(`Feature not found: ${featureId}`)
  const tcs = features[idx].test_cases ?? []
  if (!tcs.includes(testCaseId)) {
    features[idx] = { ...features[idx], test_cases: [...tcs, testCaseId] }
    await writeList(features, cwd)
  }
}

// Retirar un TC del ticket sin tocar Jira: el issue queda (label retired) y
// deja de contar como test activo del feature.
export async function removeTestCase(featureId, testCaseId, cwd = process.cwd()) {
  const features = await readList(cwd)
  const idx = features.findIndex(f => f.id === featureId || f.jira_id === featureId)
  if (idx === -1) throw new Error(`Feature not found: ${featureId}`)
  const tcs = features[idx].test_cases ?? []
  if (tcs.includes(testCaseId)) {
    features[idx] = { ...features[idx], test_cases: tcs.filter(id => id !== testCaseId) }
    await writeList(features, cwd)
  }
}
