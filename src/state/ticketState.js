import fsExtra from 'fs-extra'
import { join, dirname } from 'path'
import { createHash } from 'crypto'
import { CoreReviewSchema, ROLE_NAMES } from '../config/schema.js'

const { pathExists, readFile, writeFile, ensureDir, rename, remove } = fsExtra

// ─── Estado durable por ticket ──────────────────────────────────────────────
// `progress/<ticket>/state.json` es la fuente de verdad de gates y cierre.
// `feature_list.json` queda como proyección local (tablero/Jira), no como
// estado autoritativo. Se escribe de forma atómica y con lock best-effort:
// una interrupción no deja el ticket a medias ni pierde el punto de retoma.

const STATE_VERSION = 1
const LOCK_RETRIES = 50
const LOCK_DELAY_MS = 20
const STALE_LOCK_MS = 10_000

export function ticketStatePath(featureId, cwd = process.cwd()) {
  return join(cwd, 'progress', featureId, 'state.json')
}

function nowIso() {
  return new Date().toISOString()
}

export function hashText(text) {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex')
}

export async function hashFile(file) {
  try {
    return hashText(await readFile(file, 'utf8'))
  } catch {
    return null
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function acquireLock(file) {
  const lock = `${file}.lock`
  await ensureDir(dirname(file))
  for (let i = 0; i < LOCK_RETRIES; i++) {
    try {
      await writeFile(lock, String(process.pid), { encoding: 'utf8', flag: 'wx' })
      return lock
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err
      // Lock viejo (proceso muerto): se puede reclamar.
      try {
        const stat = await fsExtra.stat(lock)
        if (Date.now() - stat.mtimeMs > STALE_LOCK_MS) {
          await remove(lock).catch(() => {})
          continue
        }
      } catch { /* el lock desapareció: reintentar */ }
      await sleep(LOCK_DELAY_MS)
    }
  }
  throw new Error(`No se pudo bloquear ${file} (otro proceso lo está escribiendo).`)
}

async function atomicWrite(file, content) {
  await ensureDir(dirname(file))
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  await writeFile(tmp, content, 'utf8')
  try {
    await rename(tmp, file)
  } catch {
    await remove(file).catch(() => {})
    await rename(tmp, file)
  }
}

async function withLock(file, fn) {
  const lock = await acquireLock(file)
  try {
    return await fn()
  } finally {
    await remove(lock).catch(() => {})
  }
}

// ─── Defaults y migración ───────────────────────────────────────────────────

export function defaultTicketState(featureId, patch = {}) {
  const timestamp = nowIso()
  return {
    ticket: featureId,
    version: STATE_VERSION,
    created_at: timestamp,
    updated_at: timestamp,
    status: 'pending',
    arch_work_item_id: null,
    arch_comment_recorded: false,
    // Preguntas cross-sesión. Las preguntas de etapa viven en open_questions[]
    // de cada artefacto; este campo evita un archivo nuevo por ticket.
    questions: [],
    // Runs de agente y lease de escritura. No son un archivo nuevo; viven en
    // state.json para que el CLI pueda detectar background/escritores solapados.
    runs: [],
    writer_lease: null,
    gates: {
      docs: { status: 'pending' },
      qa: { status: 'pending', checks: {} },
      tests: { status: 'pending', checks: {} },
      review: { status: 'pending' },
      merge: {
        phase: 'pending',
        merged: false,
        pr: null,
        tag: null,
        release: null,
        release_skipped: false,
        jira_done: false,
        bookkeeping: false,
        closure_pending: false,
      },
    },
    ...patch,
  }
}

function mergeDeep(base, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch
  const out = { ...(base && typeof base === 'object' && !Array.isArray(base) ? base : {}) }
  for (const [key, value] of Object.entries(patch)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      out[key] = mergeDeep(out[key], value)
    } else {
      out[key] = value
    }
  }
  return out
}

function statusFromFeature(feature) {
  if (!feature) return 'pending'
  if (feature.status === 'done') return 'done'
  if (feature.discovery_done) return feature.status === 'spec_ready' ? 'spec_ready' : (feature.status ?? 'in_progress')
  return feature.status ?? 'pending'
}

function gatesFromFeature(feature) {
  const gates = {}
  if (!feature) return gates
  if (feature.discovery_done) gates.docs = { status: 'ready' }
  if (feature.impl_done) gates.tests = { status: 'approved' }
  if (feature.review_done) gates.review = { status: 'approved' }
  return gates
}

function mergePhaseFromFlags(flags = {}) {
  if (flags.done && flags.jira_done !== false) return 'done'
  if (flags.bookkeeping && flags.jira_done) return 'bookkeeping'
  if (flags.jira_done) return 'jira_done'
  if (flags.tag || flags.release_skipped) return 'tagged'
  if (flags.merged) return 'merged'
  return flags.phase ?? 'pending'
}

export function legacyMergeToGate(merge = {}) {
  return {
    phase: mergePhaseFromFlags(merge),
    merged: merge.merged === true,
    pr: merge.pr ?? null,
    tag: merge.tag ?? null,
    release: merge.release ?? null,
    release_skipped: merge.release_skipped === true,
    base_branch: merge.base_branch ?? null,
    jira_done: merge.jira_done === true,
    bookkeeping: merge.bookkeeping === true,
    closure_pending: merge.closure_pending === true,
    updated_at: merge.updated_at ?? null,
  }
}

export async function readLegacyMergeState(featureId, cwd = process.cwd()) {
  try {
    const raw = await readFile(join(cwd, 'progress', featureId, 'merge_state.json'), 'utf8')
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''))
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

async function readFeature(featureId, cwd) {
  try {
    const { getByJiraId } = await import('./featureList.js')
    return await getByJiraId(featureId, cwd)
  } catch {
    return null
  }
}

export async function readTicketState(featureId, cwd = process.cwd()) {
  const file = ticketStatePath(featureId, cwd)
  if (!await pathExists(file)) return null
  try {
    const raw = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
    if (!raw || typeof raw !== 'object') return null
    return {
      ...defaultTicketState(featureId),
      ...raw,
      gates: mergeDeep(defaultTicketState(featureId).gates, raw.gates ?? {}),
    }
  } catch {
    return null
  }
}

export async function writeTicketState(featureId, state, cwd = process.cwd()) {
  const file = ticketStatePath(featureId, cwd)
  const next = {
    ...defaultTicketState(featureId),
    ...state,
    ticket: featureId,
    version: STATE_VERSION,
    updated_at: nowIso(),
  }
  await withLock(file, () => atomicWrite(file, JSON.stringify(next, null, 2) + '\n'))
  return next
}

export async function updateTicketState(featureId, patch = {}, cwd = process.cwd()) {
  const file = ticketStatePath(featureId, cwd)
  return withLock(file, async () => {
    const current = await readTicketState(featureId, cwd)
      ?? defaultTicketState(featureId)
    const next = {
      ...mergeDeep(current, patch),
      ticket: featureId,
      version: STATE_VERSION,
      updated_at: nowIso(),
    }
    await atomicWrite(file, JSON.stringify(next, null, 2) + '\n')
    return next
  })
}

// Lectura + mutación dentro del mismo lock: evita perder una pregunta si dos
// procesos escriben state.json a la vez.
export async function mutateTicketState(featureId, mutator, cwd = process.cwd()) {
  const file = ticketStatePath(featureId, cwd)
  return withLock(file, async () => {
    const current = await readTicketState(featureId, cwd)
      ?? defaultTicketState(featureId)
    const next = (await mutator(current)) ?? current
    const persisted = {
      ...next,
      ticket: featureId,
      version: STATE_VERSION,
      updated_at: nowIso(),
    }
    await atomicWrite(file, JSON.stringify(persisted, null, 2) + '\n')
    return persisted
  })
}

export async function ensureTicketState(featureId, {
  cwd = process.cwd(),
  feature = null,
  patch = {},
  createIfMissing = true,
} = {}) {
  const existing = await readTicketState(featureId, cwd)
  if (existing) {
    if (Object.keys(patch).length === 0) return existing
    return updateTicketState(featureId, patch, cwd)
  }
  if (!createIfMissing) return null

  const resolvedFeature = feature ?? await readFeature(featureId, cwd)
  const legacyMerge = await readLegacyMergeState(featureId, cwd)
  const defaults = defaultTicketState(featureId)
  const base = mergeDeep(defaults, {
    ...patch,
    status: patch.status ?? statusFromFeature(resolvedFeature),
    gates: mergeDeep(
      mergeDeep(defaults.gates, gatesFromFeature(resolvedFeature)),
      mergeDeep(
        legacyMerge ? { merge: legacyMergeToGate(legacyMerge) } : {},
        patch.gates ?? {},
      ),
    ),
  })
  base.ticket = featureId
  base.version = STATE_VERSION
  return writeTicketState(featureId, base, cwd)
}

export async function setTicketStatus(featureId, status, cwd = process.cwd()) {
  return updateTicketState(featureId, { status }, cwd)
}

export async function setGate(featureId, gate, patch = {}, cwd = process.cwd()) {
  if (patch?.status === 'approved') {
    // Limpiar failed_at/errors de intentos previos también cuando el gate se
    // aprueba vía setGate (p. ej. gates.qa desde writeMatrixApproval).
    return mutateTicketState(featureId, (current) => {
      const gates = { ...(current.gates ?? {}) }
      const previous = gates[gate] && typeof gates[gate] === 'object' ? { ...gates[gate] } : {}
      delete previous.failed_at
      delete previous.errors
      gates[gate] = { ...previous, ...patch, updated_at: nowIso() }
      return { ...current, gates }
    }, cwd)
  }
  return updateTicketState(featureId, {
    gates: {
      [gate]: {
        ...patch,
        updated_at: nowIso(),
      },
    },
  }, cwd)
}

export async function recordCheckResult(featureId, gate, checkName, result, cwd = process.cwd()) {
  const current = await readTicketState(featureId, cwd) ?? defaultTicketState(featureId)
  const checks = {
    ...(current.gates?.[gate]?.checks ?? {}),
    [checkName]: {
      ...result,
      updated_at: nowIso(),
    },
  }
  return setGate(featureId, gate, { checks }, cwd)
}

export async function recordGateApproval(featureId, gate, {
  inputHash = null,
  extra = {},
} = {}, cwd = process.cwd()) {
  // Al aprobar, los errores/`failed_at` de intentos previos dejan de ser
  // estado vigente. Se limpian dentro del lock para no perder otros gates.
  return mutateTicketState(featureId, (current) => {
    const gates = { ...(current.gates ?? {}) }
    const previous = gates[gate] && typeof gates[gate] === 'object' ? { ...gates[gate] } : {}
    delete previous.failed_at
    delete previous.errors
    gates[gate] = {
      ...previous,
      status: 'approved',
      input_hash: inputHash,
      approved_at: nowIso(),
      approved_by: process.env.USER ?? process.env.USERNAME ?? 'unknown',
      ...extra,
    }
    return { ...current, gates }
  }, cwd)
}

export async function recordGateFailure(featureId, gate, { errors = [], extra = {} } = {}, cwd = process.cwd()) {
  return setGate(featureId, gate, {
    status: 'failed',
    failed_at: nowIso(),
    errors: errors.slice(0, 20),
    ...extra,
  }, cwd)
}

export async function markTicketDone(featureId, cwd = process.cwd()) {
  return updateTicketState(featureId, {
    status: 'done',
    done_at: nowIso(),
    gates: {
      merge: {
        phase: 'done',
        merged: true,
        done: true,
        closure_pending: false,
      },
    },
  }, cwd)
}

// ─── Fase actual y pasos pendientes ─────────────────────────────────────────

export function ticketPhase(state) {
  if (!state) return 'unknown'
  const merge = state.gates?.merge ?? {}
  if (state.status === 'done' || merge.phase === 'done' || merge.done) return 'done'
  if (merge.merged) return 'merge'
  if (state.status === 'blocked') return 'blocked'
  if (state.status === 'paused') return 'paused'
  if (state.flow_mode === 'post_impl_matrix') {
    if (state.gates?.tests?.status === 'approved') return 'merge'
    if (state.gates?.review?.status === 'approved') return 'tests'
    if (state.gates?.docs?.status === 'approved') return 'implementation'
    if (state.gates?.docs?.status === 'ready' || state.status === 'spec_ready') return 'docs'
    return 'discovery'
  }
  if (state.gates?.tests?.status === 'approved') return 'merge'
  if (state.gates?.review?.status === 'approved') return 'tests'
  if (state.gates?.qa?.status === 'approved') return 'implementation'
  if (state.gates?.docs?.status === 'approved') return 'qa'
  if (state.gates?.docs?.status === 'ready' || state.status === 'spec_ready') return 'docs'
  return 'discovery'
}

export function pendingSteps(state) {
  if (!state) return ['estado del ticket no inicializado']
  const phase = ticketPhase(state)
  if (phase === 'done') return []
  if (phase === 'merge') {
    const merge = state.gates?.merge ?? {}
    const steps = []
    if (!merge.tag && merge.release_skipped !== true) steps.push('tag de versión')
    if (!merge.jira_done) steps.push('transición Done en Jira')
    if (!merge.bookkeeping) steps.push('commit de bookkeeping')
    return steps.length > 0 ? steps : ['verificar cierre']
  }
  if (phase === 'tests') return ['harness approve tests']
  if (phase === 'implementation') return [state.flow_mode === 'post_impl_matrix'
    ? 'implementación (impl.json) → QA matriz/suite post-impl → harness approve tests'
    : 'implementación + harness approve tests']
  if (phase === 'qa') return ['matriz QA + harness approve docs']
  if (phase === 'docs') return ['revisar specs + harness approve docs']
  if (phase === 'blocked') return ['resolver bloqueo + harness unblock']
  if (phase === 'paused') return ['harness resume']
  return ['harness start <TICKET-ID>']
}

// ─── Core review ────────────────────────────────────────────────────────────
// Valida la decisión de core sin escribir estado. `final` se usa en Gate 3:
// no acepta candidatos propuestos/indecisos, conflictos ni artefactos faltantes.
export function validateCoreReview(review, { required = false, final = false } = {}) {
  const errors = []
  const warnings = []
  const addError = (message) => {
    if (!errors.includes(message)) errors.push(message)
  }
  const addWarning = (message) => {
    if (!warnings.includes(message)) warnings.push(message)
  }

  if (!review || typeof review !== 'object' || Array.isArray(review)) {
    if (required) addError('core_review: falta la decisión de core review.')
    return { errors, warnings }
  }

  const parsed = CoreReviewSchema.safeParse(review)
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      addError(`core_review.${issue.path.join('.')}: ${issue.message}`)
    }
  }

  if (final && review.status !== 'complete') {
    addError('core_review: status debe ser "complete" antes del cierre.')
  }
  if (Array.isArray(review.conflicts) && review.conflicts.length > 0 && (final || review.status === 'complete')) {
    addError(
      `core_review: ${review.conflicts.length} conflicto(s) sin resolver: ` +
      review.conflicts.map(conflict => conflict?.capability ?? conflict?.id ?? 'sin-capacidad').join(', ')
    )
  }
  if (review.waiver && !String(review.waiver.reason ?? '').trim()) {
    addError('core_review.waiver: reason vacío.')
  }

  // Los ciclos son historial append-only: para cerrar se valida la decisión
  // efectiva vigente por candidato, no propuestas históricas ya resueltas.
  const candidates = effectiveCoreCandidates(review)
  if (final && candidates.length === 0 && !String(review.summary?.reason ?? '').trim()) {
    addError('core_review: sin candidatos y sin summary.reason.')
  }

  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') continue
    const name = candidate.id ?? candidate.capability ?? 'sin-capacidad'
    const status = String(candidate.status ?? 'proposed')
    const action = String(candidate.action ?? 'undecided')
    const classification = String(candidate.classification ?? '').trim()
    const decidedBy = String(candidate.decided_by ?? '').trim()
    const reason = String(candidate.reason ?? '').trim()

    if (final && status === 'proposed') {
      addError(`core_review: "${name}" sigue en status=proposed al cierre.`)
    }
    if (final && action === 'undecided') {
      addError(`core_review: "${name}" sigue sin acción (undecided) al cierre.`)
    }
    if (status !== 'proposed' && !classification) {
      addError(`core_review: "${name}" no declara classification.`)
    }
    if (status !== 'proposed' && action !== 'undecided' && !decidedBy) {
      addError(`core_review: "${name}" no declara decided_by.`)
    }
    if (decidedBy && !ROLE_NAMES.includes(decidedBy)) {
      addError(`core_review: "${name}" tiene decided_by desconocido (${decidedBy}).`)
    }
    if ((status === 'rejected' || action === 'no_aplica') && !reason) {
      addError(`core_review: "${name}" requiere reason para rejected/no_aplica.`)
    }
    if (action === 'retire') {
      if (!reason) addError(`core_review: "${name}" requiere reason para retire.`)
      if (!Array.isArray(candidate.evidence) || candidate.evidence.length === 0) {
        if (final) addError(`core_review: "${name}" action=retire requiere evidence.`)
        else addWarning(`core_review: "${name}" action=retire todavía no declara evidence.`)
      }
    }
    if (['update', 'new', 'confirm'].includes(action)) {
      if (!String(candidate.artifact ?? '').trim()) {
        if (final) addError(`core_review: "${name}" action=${action} requiere artifact.`)
        else addWarning(`core_review: "${name}" action=${action} todavía no declara artifact.`)
      }
      if (!Array.isArray(candidate.evidence) || candidate.evidence.length === 0) {
        if (final) addError(`core_review: "${name}" action=${action} requiere evidence.`)
        else addWarning(`core_review: "${name}" action=${action} todavía no declara evidence.`)
      }
    }
  }

  return { errors, warnings }
}

// ─── Candidatos efectivos de core review ────────────────────────────────────
// Regla única para validación y consolidación: por cada id/capability queda una
// sola decisión efectiva. Una decisión (no proposed/undecided) prevalece sobre
// una propuesta; entre decisiones gana la más reciente del arreglo/ciclos.
function coreCandidateKey(candidate = {}) {
  const id = String(candidate?.id ?? '').trim()
  if (id) return id
  return String(candidate?.capability ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function coreCandidateDecided(candidate = {}) {
  const status = String(candidate?.status ?? 'proposed')
  const action = String(candidate?.action ?? 'undecided')
  return status !== 'proposed' || action !== 'undecided'
}

export function collapseCoreCandidates(list = []) {
  const byKey = new Map()
  for (const raw of Array.isArray(list) ? list : []) {
    if (!raw || typeof raw !== 'object') continue
    const key = coreCandidateKey(raw)
    if (!key) continue
    const existing = byKey.get(key)
    if (!existing) {
      byKey.set(key, raw)
      continue
    }
    const prevDecided = coreCandidateDecided(existing)
    const nextDecided = coreCandidateDecided(raw)
    if (nextDecided && !prevDecided) byKey.set(key, raw)
    else if (!nextDecided && prevDecided) byKey.set(key, existing)
    else byKey.set(key, raw)
  }
  return [...byKey.values()]
}

export function effectiveCoreCandidates(review) {
  if (!review || typeof review !== 'object') return []
  const direct = Array.isArray(review.candidates) ? review.candidates : []
  if (direct.length > 0) return collapseCoreCandidates(direct)
  const history = Array.isArray(review.cycles)
    ? review.cycles.flatMap(cycle => Array.isArray(cycle?.candidates) ? cycle.candidates : [])
    : []
  return collapseCoreCandidates(history)
}
