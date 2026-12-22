import fsExtra from 'fs-extra'
import { join } from 'path'
import { readTicketState } from './ticketState.js'
import { readOutput } from './progress.js'

const { readFile } = fsExtra

function norm(value) {
  return String(value ?? '').replace(/\\/g, '/').replace(/^\.\//, '').trim()
}

function validDocPath(value) {
  const p = norm(value)
  if (!p) return null
  if (p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.split('/').includes('..')) return null
  return p
}

export function docPathsFromImpact(docImpact) {
  if (!docImpact || typeof docImpact !== 'object') return []
  if (String(docImpact.status ?? 'none') === 'none') return []
  const docs = Array.isArray(docImpact.docs) ? docImpact.docs : []
  return docs.map(d => validDocPath(d?.path)).filter(Boolean)
}

export function docPathsFromReviewState(docReview) {
  const impacts = Array.isArray(docReview?.impacts) ? docReview.impacts : []
  const out = []
  for (const impact of impacts) {
    if (!impact || typeof impact !== 'object') continue
    const status = String(impact.status ?? 'none')
    if (status === 'none' || status === 'open') continue
    for (const d of Array.isArray(impact.docs) ? impact.docs : []) {
      const p = validDocPath(d?.path)
      if (p) out.push(p)
    }
  }
  return out
}

// Scope documental unificado (B-11/B-13): docs declarados en doc_review o en
// doc_impact de discovery/impl/qa. El commitScope y el reviewScope consumen
// esta única fuente.
export async function declaredDocPaths(featureId, cwd = process.cwd()) {
  const out = new Set()
  const state = await readTicketState(featureId, cwd).catch(() => null)
  for (const p of docPathsFromReviewState(state?.doc_review)) out.add(p)
  for (const [role, name] of [['discovery', 'discovery'], ['programador', 'programador'], ['implementer', 'implementer'], ['qa', 'qa'], ['reviewer', 'reviewer']]) {
    const output = await readOutput(name, featureId, cwd).catch(() => null)
    if (!output) continue
    void role
    for (const p of docPathsFromImpact(output.doc_impact)) out.add(p)
    for (const lesson of Array.isArray(output.lessons) ? output.lessons : []) {
      if (!lesson || String(lesson.decision ?? '') === 'waiver') continue
      const p = validDocPath(lesson.path)
      if (p) out.add(p)
    }
  }
  return [...out].sort()
}

export function docPathsMentionedInTasks(tasksText = '') {
  const out = new Set()
  const text = String(tasksText ?? '')
  const re = /\bdocs\/[A-Za-z0-9._@%+\-/]+\.(?:md|mdx)\b/gi
  let match
  while ((match = re.exec(text)) !== null) out.add(norm(match[0]))
  return [...out].sort()
}

export async function readTasksText(featureId, cwd = process.cwd()) {
  return readFile(join(cwd, 'progress', featureId, 'specs', 'tasks.md'), 'utf8').catch(() => '')
}
