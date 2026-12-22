import { readFile, writeFile, rename, mkdir, open, rm, stat, appendFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  normalizeQuestion,
  questionIdentity,
  questionFormFingerprint,
  isActiveQuestionStatus,
} from './question-contract.mjs'

// Helper compartido por el plugin OpenCode. Mantiene el mismo contrato de
// estado que el CLI: `state.json.questions`, lock `state.json.lock`, historial
// en `progress/history.md` y dedupe por identidad (pregunta + dueño).
//
// El plugin no crea archivos por ticket: solo escribe state.json e history.md.

const LOCK_RETRIES = 50
const LOCK_DELAY_MS = 20
const STALE_LOCK_MS = 10_000
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

export function resolveTicket(cwd = process.cwd()) {
  if (process.env.HARNESS_TICKET) return String(process.env.HARNESS_TICKET)
  try {
    const list = JSON.parse(readFileSync(join(cwd, 'feature_list.json'), 'utf8'))
    const active = (Array.isArray(list) ? list : [])
      .filter(item => ['in_progress', 'paused', 'blocked', 'discovering', 'spec_ready'].includes(item?.status))
      .sort((a, b) => {
        const rank = status => status === 'in_progress' ? 0 : status === 'discovering' ? 1 : status === 'spec_ready' ? 2 : 3
        return rank(a?.status) - rank(b?.status)
      })
    if (active[0]?.jira_id) return String(active[0].jira_id)
  } catch { /* sin lista */ }
  try {
    const text = readFileSync(join(cwd, 'progress', 'current.md'), 'utf8')
    const match = text.match(/\*\*Ticket:\*\*\s*([A-Za-z0-9_-]+)/)
    if (match) return match[1]
  } catch { /* sin handoff */ }
  return null
}

export async function readState(file) {
  try { return JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, '')) } catch { return null }
}

export async function atomicWrite(file, value) {
  await mkdir(dirname(file), { recursive: true }).catch(() => {})
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8')
  await rename(tmp, file).catch(async () => {
    await writeFile(file, JSON.stringify(value, null, 2) + '\n', 'utf8')
    await rm(tmp, { force: true }).catch(() => {})
  })
}

// Mismo lock que el CLI (`state.json.lock`), con reclamo de lock viejo.
export async function withStateLock(file, fn) {
  await mkdir(dirname(file), { recursive: true }).catch(() => {})
  const lock = `${file}.lock`
  for (let i = 0; i < LOCK_RETRIES; i++) {
    try {
      const handle = await open(lock, 'wx')
      await handle.writeFile(String(process.pid)).catch(() => {})
      try { return await fn() } finally {
        await handle.close().catch(() => {})
        await rm(lock, { force: true }).catch(() => {})
      }
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err
      try {
        const info = await stat(lock)
        if (Date.now() - info.mtimeMs > STALE_LOCK_MS) {
          await rm(lock, { force: true }).catch(() => {})
          continue
        }
      } catch { /* el lock desapareció: reintentar */ }
      await sleep(LOCK_DELAY_MS)
    }
  }
  return null
}

export async function appendHistory(cwd, entry) {
  const file = join(cwd, 'progress', 'history.md')
  await mkdir(dirname(file), { recursive: true }).catch(() => {})
  const line = `\n---\n**${new Date().toISOString()}**\n\n${entry}\n`
  await appendFile(file, line, 'utf8').catch(() => {})
}

function formText(form) {
  return String(
    form?.title ??
    form?.question ??
    form?.fields?.[0]?.title ??
    form?.fields?.[0]?.label ??
    ''
  ).trim()
}

async function findArtifactQuestion(ticket, text, owner, cwd) {
  const identity = questionIdentity({ question: text, owner })
  const artifacts = [
    [`progress/${ticket}/discovery.json`, 'discovery'],
    [`progress/${ticket}/qa_matrix.json`, 'qa_matrix'],
    [`progress/${ticket}/impl.json`, 'impl'],
    [`progress/${ticket}/review.json`, 'review'],
  ]
  for (const [rel, source] of artifacts) {
    let raw = null
    try { raw = JSON.parse((await readFile(join(cwd, rel), 'utf8')).replace(/^\uFEFF/, '')) } catch { continue }
    for (const item of (Array.isArray(raw?.open_questions) ? raw.open_questions : [])) {
      const description = String(item?.description ?? item?.question ?? '').trim()
      if (!description) continue
      if (questionIdentity({ question: description, owner: item?.owner ?? 'human' }) !== identity) continue
      return {
        question: description,
        owner: item?.owner ?? owner,
        impact: item?.impact ?? 'conditions_result',
        evidence: item?.evidence ?? null,
        artifact: rel,
        source,
      }
    }
  }
  return null
}

export async function upsertQuestion(ticket, form = {}, answer = undefined, cwd = process.cwd()) {
  const file = join(cwd, 'progress', ticket, 'state.json')
  const formId = String(form?.id ?? '')
  const text = formText(form) || 'Pregunta de OpenCode'
  const owner = 'human'
  const seed = await findArtifactQuestion(ticket, text, owner, cwd)
  let created = false
  let changed = false
  let question = null

  await withStateLock(file, async () => {
    const state = await readState(file)
    if (!state) return
    const questions = Array.isArray(state.questions) ? [...state.questions] : []
    const identity = questionIdentity({ question: text, owner })
    let index = questions.findIndex(item =>
      isActiveQuestionStatus(item.status) && formId && item.form_id === formId
    )
    if (index < 0) {
      index = questions.findIndex(item =>
        isActiveQuestionStatus(item.status) && questionIdentity(item) === identity
      )
    }

    if (index < 0) {
      const finalText = seed?.question ?? text
      const fp = questionFormFingerprint(finalText, formId)
      question = {
        id: formId ? `opencode-form:${formId}` : `q-${fp.slice(0, 12)}`,
        form_id: formId || null,
        fingerprint: fp,
        question: finalText,
        impact: seed?.impact ?? 'conditions_result',
        owner: seed?.owner ?? owner,
        status: 'open',
        source: seed?.source ?? 'opencode-form',
        artifact: seed?.artifact ?? null,
        evidence: seed?.evidence ?? null,
        asked_by: 'leader',
        session_id: form?.sessionID ?? null,
        parent_session_id: null,
        answer: null,
        answered_by: null,
        answered_at: null,
        consumed_by: null,
        consumed_at: null,
        created_at: new Date().toISOString(),
      }
      questions.push(question)
      created = true
      changed = true
    } else {
      question = { ...questions[index] }
      if (formId) question.form_id = formId
      if (form?.sessionID) question.session_id = form.sessionID
    }

    if (answer !== undefined) {
      question.status = 'answered'
      question.answer = typeof answer === 'string' ? answer : JSON.stringify(answer)
      question.answered_by = 'human'
      question.answered_at = new Date().toISOString()
      changed = true
    }

    if (index >= 0) questions[index] = question
    await atomicWrite(file, { ...state, questions, updated_at: new Date().toISOString() })
  })

  if (created) {
    await appendHistory(cwd, `[Q] opencode-form: ${question.question} (owner=human, impact=conditions_result)`)
  }
  if (answer !== undefined && question) {
    await appendHistory(cwd, `[A] human: ${question.question} -> ${question.answer}`)
  }
  return { question, created, changed }
}

export async function cancelQuestion(ticket, formId, cwd = process.cwd()) {
  const file = join(cwd, 'progress', ticket, 'state.json')
  let question = null
  await withStateLock(file, async () => {
    const state = await readState(file)
    if (!state) return
    const questions = (state.questions ?? []).map(item => {
      if (!formId || item.form_id !== formId) return item
      question = {
        ...item,
        status: 'cancelled',
        cancelled_at: new Date().toISOString(),
      }
      return question
    })
    await atomicWrite(file, { ...state, questions, updated_at: new Date().toISOString() })
  })
  if (question) {
    await appendHistory(cwd, `[C] opencode-form: cancelada ${question.id}`)
  }
  return { question }
}
