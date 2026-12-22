import fsExtra from 'fs-extra'
import { join } from 'path'
import { readTicketState, mutateTicketState } from './ticketState.js'
import { appendHistory } from './progress.js'
import {
  normalizeQuestion,
  questionIdentity,
  questionFingerprint,
  isActiveQuestionStatus,
} from './questionContract.js'

const { pathExists, readFile } = fsExtra

const ANSWERED = 'answered'
const CONSUMED = 'consumed'
const OPEN = 'open'

export { normalizeQuestion, questionIdentity, questionFingerprint }

export function openQuestions(state = {}) {
  return (state.questions ?? []).filter(question => question.status === OPEN)
}

export function answeredQuestions(state = {}) {
  return (state.questions ?? []).filter(question => question.status === ANSWERED)
}

function nowIso() {
  return new Date().toISOString()
}

export async function askQuestion(ticket, input = {}, cwd = process.cwd()) {
  const description = String(input.question ?? input.description ?? '').trim()
  if (!description) throw new Error('question vacía')
  const owner = String(input.owner ?? 'human')
  const identity = questionIdentity({ question: description, owner })

  // Dedupe contra state + open_questions[] ANTES de crear. Si la pregunta ya
  // vive en un artefacto, se materializa en state enlazada a su artefacto para
  // que answer/consume tengan un id estable.
  const view = await collectQuestions(ticket, cwd).catch(() => null)
  const prior = [...(view?.open ?? []), ...(view?.answered ?? [])]
    .find(item => questionIdentity(item) === identity)
  if (prior?.origin === 'state') {
    return { question: prior, created: false, state: view?.state ?? null }
  }

  const artifact = prior?.artifact ?? (input.artifact ? String(input.artifact) : null)
  const source = prior?.source ?? String(input.source ?? 'state')
  const fingerprint = questionFingerprint({ question: description, owner, artifact, source })
  let created = false
  let question = null
  const state = await mutateTicketState(ticket, current => {
    const questions = Array.isArray(current.questions) ? [...current.questions] : []
    const existing = questions.find(item =>
      isActiveQuestionStatus(item.status) &&
      (item.fingerprint === fingerprint || questionIdentity(item) === identity)
    )
    if (existing) {
      question = existing
      return current
    }
    let id = `q-${fingerprint.slice(0, 12)}`
    if (questions.some(item => item.id === id)) {
      let suffix = 2
      while (questions.some(item => item.id === `${id}-${suffix}`)) suffix++
      id = `${id}-${suffix}`
    }
    question = {
      id,
      fingerprint,
      question: description,
      impact: prior?.impact ?? input.impact ?? 'conditions_result',
      owner,
      status: OPEN,
      source,
      artifact,
      evidence: prior?.evidence ?? null,
      asked_by: input.asked_by ?? null,
      session_id: input.session_id ?? null,
      parent_session_id: input.parent_session_id ?? null,
      answer: null,
      answered_by: null,
      answered_at: null,
      consumed_by: null,
      consumed_at: null,
      created_at: nowIso(),
    }
    questions.push(question)
    created = true
    return { ...current, questions }
  }, cwd)
  if (created) {
    await appendHistory(
      `[Q] ${question.source}${question.artifact ? ` (${question.artifact})` : ''}: ${question.question} ` +
      `(owner=${question.owner}, impact=${question.impact})`,
      cwd
    ).catch(() => {})
  }
  return { question, created, state }
}

export async function answerQuestion(ticket, id, answer, { by = 'human' } = {}, cwd = process.cwd()) {
  const text = String(answer ?? '').trim()
  if (!text) throw new Error('respuesta vacía')
  // Una pregunta de `open_questions[]` puede no estar materializada en state.
  // Al responderla se materializa con su artefacto/fuente y luego se responde.
  const currentState = await readTicketState(ticket, cwd).catch(() => null)
  if (!(currentState?.questions ?? []).some(item => item.id === id)) {
    const view = await collectQuestions(ticket, cwd).catch(() => null)
    const artifact = (view?.open ?? []).find(item => item.id === id && item.origin === 'artifact')
    if (artifact) {
      const materialized = await askQuestion(ticket, {
        question: artifact.question,
        owner: artifact.owner,
        impact: artifact.impact,
        artifact: artifact.artifact,
        source: artifact.source,
      }, cwd)
      id = materialized.question.id
    }
  }

  let changed = false
  let question = null
  const state = await mutateTicketState(ticket, current => {
    const questions = Array.isArray(current.questions) ? [...current.questions] : []
    const index = questions.findIndex(item => item.id === id)
    if (index < 0) throw new Error(`pregunta no encontrada: ${id}`)
    const currentQuestion = questions[index]
    if (currentQuestion.status !== OPEN) {
      question = currentQuestion
      return current
    }
    question = {
      ...currentQuestion,
      status: ANSWERED,
      answer: text,
      answered_by: String(by),
      answered_at: nowIso(),
    }
    questions[index] = question
    changed = true
    return { ...current, questions }
  }, cwd)
  if (changed) {
    await appendHistory(`[A] ${by}: ${question.question} -> ${question.answer}`, cwd).catch(() => {})
  }
  return { question, changed, state }
}

export async function consumeQuestion(ticket, id, { by = 'leader' } = {}, cwd = process.cwd()) {
  let changed = false
  let question = null
  const state = await mutateTicketState(ticket, current => {
    const questions = Array.isArray(current.questions) ? [...current.questions] : []
    const index = questions.findIndex(item => item.id === id)
    if (index < 0) throw new Error(`pregunta no encontrada: ${id}`)
    const currentQuestion = questions[index]
    if (currentQuestion.status !== ANSWERED) {
      question = currentQuestion
      return current
    }
    question = {
      ...currentQuestion,
      status: CONSUMED,
      consumed_by: String(by),
      consumed_at: nowIso(),
    }
    questions[index] = question
    changed = true
    return { ...current, questions }
  }, cwd)
  if (changed) {
    await appendHistory(`[C] ${by}: consumida ${question.id}`, cwd).catch(() => {})
  }
  return { question, changed, state }
}

// Consumo masivo para el leader: marca todas las respuestas pendientes (o un
// subconjunto) como consumidas en una sola mutación.
export async function consumeAnsweredQuestions(ticket, { by = 'leader', ids = null } = {}, cwd = process.cwd()) {
  const targetIds = Array.isArray(ids) && ids.length > 0 ? new Set(ids.map(String)) : null
  const consumed = []
  const state = await mutateTicketState(ticket, current => {
    const questions = Array.isArray(current.questions) ? [...current.questions] : []
    let changed = false
    const next = questions.map(item => {
      if (item.status !== ANSWERED) return item
      if (targetIds && !targetIds.has(item.id)) return item
      changed = true
      const updated = {
        ...item,
        status: CONSUMED,
        consumed_by: String(by),
        consumed_at: nowIso(),
      }
      consumed.push(updated)
      return updated
    })
    return changed ? { ...current, questions: next } : current
  }, cwd)
  if (consumed.length > 0) {
    await appendHistory(
      `[C] ${by}: consumidas ${consumed.map(item => item.id).join(', ')}`,
      cwd
    ).catch(() => {})
  }
  return { questions: consumed, changed: consumed.length > 0, state }
}

async function readQuestionsFromArtifact(cwd, rel, source) {
  const file = join(cwd, rel)
  if (!await pathExists(file)) return []
  try {
    const raw = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
    return Array.isArray(raw?.open_questions)
      ? raw.open_questions.map(item => ({ ...item, artifact: rel, source }))
      : []
  } catch {
    return []
  }
}

// Fuente de lectura para leader/status: state + open_questions de artefactos.
// No crea archivos y deduplica por fingerprint.
export async function collectQuestions(ticket, cwd = process.cwd()) {
  const state = await readTicketState(ticket, cwd).catch(() => null)
  const stateQuestions = Array.isArray(state?.questions) ? state.questions : []
  // La identidad (pregunta + dueño) manda sobre el fingerprint: así una
  // pregunta del leader y la misma en open_questions[] no se muestran dos veces.
  // Cualquier pregunta de state (open/answered/consumed/cancelled) tapa la
  // misma pregunta de un artefacto: una respuesta consumida ya cerró el ciclo
  // aunque el artefacto no se haya editado. Re-preguntar crea una nueva state
  // question porque `askQuestion` no reutiliza consumed/cancelled.
  const stateIdentities = new Set(stateQuestions.map(item => questionIdentity(item)))
  const artifactIdentities = new Set()
  const artifacts = [
    ['progress/' + ticket + '/discovery.json', 'discovery'],
    ['progress/' + ticket + '/qa_matrix.json', 'qa_matrix'],
    ['progress/' + ticket + '/impl.json', 'impl'],
    ['progress/' + ticket + '/review.json', 'review'],
  ]
  const artifactQuestions = []
  for (const [rel, source] of artifacts) {
    for (const item of await readQuestionsFromArtifact(cwd, rel, source)) {
      const description = String(item.description ?? item.question ?? '').trim()
      if (!description) continue
      const owner = item.owner ?? 'human'
      const identity = questionIdentity({ question: description, owner })
      if (stateIdentities.has(identity) || artifactIdentities.has(identity)) continue
      artifactIdentities.add(identity)
      const fingerprint = questionFingerprint({
        question: description,
        owner,
        artifact: rel,
        source,
      })
      artifactQuestions.push({
        id: item.id ? String(item.id) : `q-${fingerprint.slice(0, 12)}`,
        fingerprint,
        question: description,
        impact: item.impact ?? 'conditions_result',
        owner,
        status: OPEN,
        source,
        artifact: rel,
        evidence: item.evidence ?? null,
        origin: 'artifact',
      })
    }
  }
  return {
    open: [
      ...stateQuestions.filter(item => item.status === OPEN).map(item => ({ ...item, origin: 'state' })),
      ...artifactQuestions,
    ],
    answered: stateQuestions.filter(item => item.status === ANSWERED).map(item => ({ ...item, origin: 'state' })),
    consumed: stateQuestions.filter(item => item.status === CONSUMED).map(item => ({ ...item, origin: 'state' })),
    state,
  }
}

// Bloque compacto para el handoff/current.md. La fuente sigue siendo state +
// open_questions; esto solo lo hace visible al leader/humano.
export async function openQuestionsHandoff(ticket, cwd = process.cwd()) {
  const view = await collectQuestions(ticket, cwd).catch(() => ({ open: [], answered: [] }))
  const lines = ['## Open questions']
  if (view.open.length === 0) lines.push('- Ninguna.')
  else {
    lines.push(...view.open.slice(0, 12).map(question => {
      const where = question.artifact ? ` [${question.source}]` : ''
      return `- ${question.question} (impact=${question.impact ?? 'info'})${where}`
    }))
  }
  if ((view.answered ?? []).length > 0) {
    lines.push(
      `- ${view.answered.length} respuesta(s) pendiente(s) de consumir: ` +
      '`harness questions consume --all-answered`'
    )
  }
  return lines.join('\n')
}
