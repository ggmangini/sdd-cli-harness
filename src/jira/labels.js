import * as jira from './client.js'
import { appendHistory } from '../state/progress.js'

// ─── Label constants ──────────────────────────────────────────────────────────

export const HARNESS_LABELS = {
  READY:        'harness:ready',
  DEV:          'harness:dev',
  DESIGN:       'harness:design',
  SPIKE:        'harness:spike',
  ARCHITECTURE: 'harness:architecture',
  BLOCKED:      'harness:blocked',
}

export const TC_CATEGORY_LABELS = {
  AUTOMATED: 'harness:tc-automated',
  MANUAL:    'harness:tc-manual',
}

export const TC_GRANULARITY_LABELS = {
  UNIT:        'harness:tc-unit',
  INTEGRATION: 'harness:tc-integration',
  E2E:         'harness:tc-e2e',
  SECURITY:    'harness:tc-security',
  VOLUME:      'harness:tc-volume',
}

// ─── Add / Remove ─────────────────────────────────────────────────────────────

export async function addLabel(ticketId, label) {
  const current = await jira.getLabels(ticketId)
  if (!current.includes(label)) {
    await jira.setLabels(ticketId, [...current, label])
  }
}

export async function removeLabel(ticketId, label) {
  const current = await jira.getLabels(ticketId)
  const updated = current.filter(l => l !== label)
  if (updated.length !== current.length) {
    await jira.setLabels(ticketId, updated)
  }
}

export async function getTicketLabels(ticketId) {
  return jira.getLabels(ticketId)
}

// ─── Block / Unblock ─────────────────────────────────────────────────────────

export async function blockTicket(ticketId, reason, bugId, cwd = process.cwd()) {
  await addLabel(ticketId, HARNESS_LABELS.BLOCKED)
  const comment = bugId
    ? `[harness:blocked] ${reason}. Referencia: progress/${ticketId}/blocked.md. Bug creado: ${bugId}`
    : `[harness:blocked] ${reason}. Referencia: progress/${ticketId}/blocked.md`
  await jira.addComment(ticketId, comment)
  await appendHistory(`harness:blocked added to ${ticketId}: ${reason}`, cwd)
}

export async function unblockTicket(ticketId, resolution, cwd = process.cwd()) {
  await removeLabel(ticketId, HARNESS_LABELS.BLOCKED)
  await jira.addComment(ticketId, `[harness:unblocked] ${resolution}`)
  await appendHistory(`harness:blocked removed from ${ticketId}: ${resolution}`, cwd)
}

// ─── Defensive cleanup ───────────────────────────────────────────────────────

export async function cleanStaleBlockedLabel(ticketId, localStatus, cwd = process.cwd()) {
  const labels = await jira.getLabels(ticketId)
  if (labels.includes(HARNESS_LABELS.BLOCKED) && localStatus !== 'blocked') {
    await removeLabel(ticketId, HARNESS_LABELS.BLOCKED)
    await appendHistory(
      `Stale harness:blocked removed from ${ticketId} (local status was: ${localStatus})`,
      cwd
    )
    return true
  }
  return false
}

// ─── Detect harness label type ────────────────────────────────────────────────

export function detectTaskType(labels = []) {
  if (labels.includes(HARNESS_LABELS.SPIKE))  return 'spike'
  if (labels.includes(HARNESS_LABELS.DESIGN)) return 'design'
  if (labels.includes(HARNESS_LABELS.DEV))    return 'dev'
  return 'dev' // default for unlabeled tasks
}
