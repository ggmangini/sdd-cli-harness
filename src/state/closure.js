// ─── Máquina de estados del cierre de Gate 3 ────────────────────────────────
// Un merge puede quedar a medias (PR mergeado, tag/Done/bookkeeping pendientes)
// y un rerun debe completar SOLO lo que falta. Estas funciones son puras: la
// integración con GitHub/git/Jira vive en approve.js y mergeDetection.js.

export const CLOSURE_PHASES = ['pending', 'merged', 'tagged', 'jira_done', 'bookkeeping', 'done', 'reopened']

export const CLOSURE_STEP_LABELS = {
  merge: 'merge del PR',
  tag: 'tag de versión',
  jira_done: 'transición Done en Jira',
  bookkeeping: 'commit de bookkeeping',
  done: 'marcar el ticket como done',
}

function phaseIndex(phase) {
  const index = CLOSURE_PHASES.indexOf(phase)
  return index === -1 ? 0 : index
}

// Verifica la evidencia mínima de cierre (M24.3). Si el estado dice done pero
// falta evidencia, el ticket se reabre. Puro.
export function verifyClosureEvidence(merge = {}, requirements = {}) {
  const requireRemote = requirements.require_remote !== false
  const requireTag = requirements.require_tag !== false
  const requireJiraDone = requirements.require_jira_done !== false
  const facts = merge?.facts ?? {}
  const evidence = merge?.evidence ?? []
  const missing = []
  if (requireRemote && !facts.merge_commit) missing.push('merge')
  if (requireTag && !facts.tag_sha) missing.push('tag')
  if (requireJiraDone && !facts.jira_status) missing.push('jira_done')
  if (merge?.bookkeeping === true && !evidence.some(e => e?.step === 'bookkeeping')) missing.push('bookkeeping')
  return { ok: missing.length === 0, missing }
}

// Deriva el avance desde flags y/o phase. Tolera estados legados que solo
// tienen `merged`, `tag`, etc. sin `phase`. Si `requirements` se pasa, `done`
// exige evidencia (M24.3).
export function closurePlan(merge = {}, requirements = null) {
  const phase = merge?.phase ?? 'pending'
  const reopenedPhase = phase === 'reopened' || merge?.reopened === true
  const merged = reopenedPhase || merge?.merged === true || phaseIndex(phase) >= phaseIndex('merged')
  const releaseSkipped = merge?.release_skipped === true
  const tagged = releaseSkipped || (merge?.tag !== undefined
    ? Boolean(merge.tag)
    : phaseIndex(phase) >= phaseIndex('tagged'))
  const jiraDone = merge?.jira_done !== undefined
    ? merge.jira_done === true
    : phaseIndex(phase) >= phaseIndex('jira_done')
  const bookkeeping = merge?.bookkeeping !== undefined
    ? merge.bookkeeping === true
    : phaseIndex(phase) >= phaseIndex('bookkeeping')
  let done = merge?.done !== undefined
    ? merge.done === true
    : phase === 'done'
  if (reopenedPhase) done = false
  let reopened = reopenedPhase
  if (done && requirements) {
    const evidence = verifyClosureEvidence(merge, requirements)
    if (!evidence.ok) { done = false; reopened = true }
  }

  const pending = []
  if (!merged) pending.push('merge')
  else {
    if (!tagged) pending.push('tag')
    if (!jiraDone) pending.push('jira_done')
    if (!bookkeeping) pending.push('bookkeeping')
    if (!done) pending.push('done')
  }

  return {
    phase: reopened ? 'reopened' : phase,
    merged,
    tagged,
    releaseSkipped,
    jiraDone,
    bookkeeping,
    done,
    reopened,
    pending,
    next: pending[0] ?? 'complete',
    complete: pending.length === 0 && !reopened && merge?.closure_pending !== true,
  }
}

export function closurePendingLabels(merge = {}) {
  return closurePlan(merge).pending.map(step => CLOSURE_STEP_LABELS[step] ?? step)
}

// Mensaje derivado del estado real. Nunca imprime "re-corre" sin decir qué
// falta; nunca induce a crear otro PR si ya hay merge.
export function closureMessage(merge = {}, { featureId = 'el ticket', pr = null } = {}) {
  const plan = closurePlan(merge)
  const id = featureId ?? 'el ticket'
  if (plan.complete) {
    return `✓ ${id} ya está cerrado. No hay nada que re-ejecutar.`
  }
  if (!plan.merged) {
    return `Falta el merge de ${id}. Re-corre: harness approve merge ${id}`
  }
  const prText = pr ?? merge?.pr
  const mergedLine = prText
    ? `${id} ya está mergeado (PR #${prText}).`
    : `${id} ya está mergeado.`
  return `${mergedLine} Falta: ${closurePendingLabels(merge).join(', ')}. ` +
    `Re-corre: harness approve merge --resume-closure ${id}`
}

// Aplica el resultado de una reconciliación remota/git sin retroceder pasos
// ya completados. `remote` = { merged, pr } | null.
export function applyRemoteMerge(merge = {}, remote = null, { source = 'github' } = {}) {
  if (!remote?.merged) return { ...merge, reconciled: false }
  const plan = closurePlan(merge)
  if (plan.merged && plan.done) {
    return { ...merge, reconciled: true, source, pr: merge.pr ?? remote.pr ?? null }
  }
  return {
    ...merge,
    merged: true,
    pr: merge.pr ?? remote.pr ?? null,
    phase: plan.done ? 'done'
      : plan.bookkeeping ? 'bookkeeping'
        : plan.jiraDone ? 'jira_done'
          : plan.tagged ? 'tagged' : 'merged',
    closure_pending: !plan.done,
    reconciled: true,
    source,
    reconciled_at: new Date().toISOString(),
  }
}
