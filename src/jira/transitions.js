import * as jira from './client.js'
import { appendHistory } from '../state/progress.js'
import { readList, writeList } from '../state/featureList.js'
import { loadHarnessConfig } from '../config/loader.js'
import chalk from 'chalk'

const SLOT_LABELS = {
  in_review:   'In Review',
  in_progress: 'In Progress',
  qa_status:   'In QA / Testing',
  reopen:      'Reopen / Back to In Progress',
  done:        'Done',
}

// ─── Caché honesto de Jira ───────────────────────────────────────────────────
// `feature_list.jira_status` es una CACHÉ, no la fase local. Solo se actualiza
// con una lectura real de Jira (después de una transición exitosa o de un
// fallback que sí pudo leer el ticket). Un comentario de fallback no inventa
// un estado: si no se pudo leer, la caché queda como estaba.
export async function readJiraStatus(ticketId) {
  try {
    const ticket = await jira.getTicket(ticketId)
    return ticket?.fields?.status?.name ?? null
  } catch {
    return null
  }
}

export async function cacheJiraStatus(ticketId, jiraStatus, cwd = process.cwd()) {
  if (!jiraStatus) return null
  try {
    const features = await readList(cwd)
    const index = features.findIndex(f => f.jira_id === ticketId)
    if (index === -1) return null
    features[index] = {
      ...features[index],
      jira_status: jiraStatus,
      last_synced: new Date().toISOString(),
    }
    await writeList(features, cwd)
    return jiraStatus
  } catch {
    return null
  }
}

// ─── Execute a transition slot ────────────────────────────────────────────────

export async function transition(ticketId, slot, context = '', cwd = process.cwd()) {
  const config = await loadHarnessConfig(cwd)
  const transitionId = config.jira.transitions[slot]

  if (transitionId) {
    try {
      await jira.doTransition(ticketId, transitionId)
      // La transición pudo aceptarse sin llegar al estado esperado (workflow
      // intermedio). La caché se actualiza con la lectura real, no con el slot.
      const jiraStatus = await readJiraStatus(ticketId)
      await cacheJiraStatus(ticketId, jiraStatus, cwd)
      await appendHistory(
        `Transition: ${ticketId} → ${SLOT_LABELS[slot] ?? slot} (id: ${transitionId})` +
        (jiraStatus ? ` [Jira: ${jiraStatus}]` : ''),
        cwd
      )
      return { success: true, method: 'transition', jira_status: jiraStatus }
    } catch (err) {
      // Transition failed (e.g. not available from current status).
      // El fallback NUNCA revienta el flujo: si el comentario también falla
      // (red caída), se avisa y se sigue con método honesto.
      console.warn(chalk.yellow(
        `⚠ Transition "${SLOT_LABELS[slot]}" not available for ${ticketId}. Adding comment instead.`
      ))
      const comment = await fallbackComment(ticketId, slot, context, cwd)
      const jiraStatus = await readJiraStatus(ticketId)
      await cacheJiraStatus(ticketId, jiraStatus, cwd)
      return {
        success: false,
        method: comment.commented ? 'comment_fallback' : 'comment_failed',
        jira_status: jiraStatus,
        error: err.message,
      }
    }
  } else {
    // Sin transición configurada: fallback a comentario SIN romper el flujo
    // (hay workflows que por diseño no tienen el status). Si el proyecto la
    // declara obligatoria, el gate falla en vez de mentir sobre el estado.
    if ((config.jira.transitions_required ?? []).includes(slot)) {
      throw new Error(
        `Transición "${SLOT_LABELS[slot] ?? slot}" obligatoria para ${ticketId}, ` +
        `pero jira.transitions.${slot} no está configurada.`
      )
    }
    console.log(chalk.yellow(
      `  ⚠ Sin transición "${SLOT_LABELS[slot] ?? slot}" configurada para ${ticketId} — dejando comentario en vez de transicionar.`
    ))
    const comment = await fallbackComment(ticketId, slot, context, cwd)
    const jiraStatus = await readJiraStatus(ticketId)
    await cacheJiraStatus(ticketId, jiraStatus, cwd)
    return {
      success: false,
      method: comment.commented ? 'comment_fallback' : 'comment_failed',
      jira_status: jiraStatus,
    }
  }
}

// ─── Fallback to comment ──────────────────────────────────────────────────────

async function fallbackComment(ticketId, slot, context, cwd) {
  const label = SLOT_LABELS[slot] ?? slot
  const msg = context
    ? `[harness] Expected transition: ${label}. ${context}`
    : `[harness] Expected transition: ${label}.`
  let commented = false
  try {
    await jira.addComment(ticketId, msg)
    commented = true
  } catch (err) {
    console.warn(chalk.yellow(
      `  ⚠ Ni la transición ni el comentario llegaron a Jira para ${ticketId} (${err.message}) — sigue el flujo, queda en historial local.`
    ))
  }
  try {
    await appendHistory(
      `Transition fallback (comment): ${ticketId} → ${label}`,
      cwd
    )
  } catch { /* disco lleno: el flujo ya avisó arriba */ }
  return { commented }
}

// ─── Wizard: map project transitions to slots ─────────────────────────────────

export async function wizardMapTransitions(projectKey, sampleTicketId) {
  const { default: inquirer } = await import('inquirer')
  const transitions = await jira.getTransitions(sampleTicketId)

  if (transitions.length === 0) {
    console.log(chalk.yellow('No transitions found. All slots will use comment fallback.'))
    return {}
  }

  const choices = [
    ...transitions.map(t => ({ name: `${t.name} (id: ${t.id})`, value: t.id })),
    { name: '[N] No equivalent — use comment fallback', value: null },
  ]

  const result = {}

  console.log(chalk.cyan('\nMap your Jira transitions to harness flow stages:\n'))

  for (const [slot, label] of Object.entries(SLOT_LABELS)) {
    const { transitionId } = await inquirer.prompt([{
      type: 'list',
      name: 'transitionId',
      message: `Which transition corresponds to "${label}"?`,
      choices,
    }])
    result[slot] = transitionId
  }

  return result
}
