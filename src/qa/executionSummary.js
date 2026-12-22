export const SUMMARY_STATUSES = [
  'passed',
  'failed',
  'timeout',
  'not_run',
  'budget_exceeded',
  'check_defect',
  'environment_blocked',
  'skipped',
  'manual',
  'blocked',
]

export function summarizeExecutionStatuses(entries = []) {
  const counts = Object.fromEntries(SUMMARY_STATUSES.map(status => [status, 0]))
  let total = 0
  for (const entry of entries ?? []) {
    const status = String(entry?.status ?? 'not_run')
    if (!Object.prototype.hasOwnProperty.call(counts, status)) continue
    counts[status]++
    total++
  }
  return { total, counts }
}

export function summarizeDeclaredTests(testsRun = []) {
  return summarizeExecutionStatuses((testsRun ?? []).map(test => ({
    status: test?.status ?? 'not_run',
  })))
}

export function formatStatusSummary(summary = {}) {
  const total = summary.total ?? 0
  const counts = summary.counts ?? {}
  const parts = SUMMARY_STATUSES
    .filter(status => (counts[status] ?? 0) > 0)
    .map(status => `${counts[status]} ${status}`)
  return parts.length > 0 ? `${total}: ${parts.join(' · ')}` : '0 ejecuciones'
}
