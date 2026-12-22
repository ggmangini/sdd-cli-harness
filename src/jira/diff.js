import { readList, writeList } from '../state/featureList.js'
import { appendHistory } from '../state/progress.js'
import * as jira from './client.js'
import chalk from 'chalk'

// ─── Build JQL ────────────────────────────────────────────────────────────────

export function buildJQL(config, allFlag = false) {
  // config.project.jira_project es el campo correcto en HarnessConfigSchema
  const projectKey = config.project?.jira_project ?? config.jira?.project ?? ''

  const assigneeFilter = config.jira.filter_by_assignee && !allFlag
    ? 'AND assignee = currentUser()'
    : ''

  const excluded = config.jira.excluded_statuses?.length
    ? `AND status not in ("${config.jira.excluded_statuses.join('","')}")`
    : ''

  return `project = "${projectKey}"
    AND labels = "harness:ready"
    ${assigneeFilter}
    AND statusCategory != done
    ${excluded}
    ORDER BY priority DESC`
}

// ─── Normalize Jira status to local status ────────────────────────────────────
// Considera el tipo de ticket: Epics en "In Progress" no van a in_progress
// (su flujo en harness es pending → spec_ready → in_progress solo para Stories)

export function normalizeJiraStatus(jiraStatus, statusMap = {}, ticketType = 'Story') {
  if (statusMap[jiraStatus]) return statusMap[jiraStatus]

  const lower = jiraStatus.toLowerCase()
  const isEpic = ticketType.toLowerCase() === 'epic'

  if (lower.includes('progress') || lower.includes('doing')) {
    // Epics en progreso en Jira → pending en harness (esperan descomposición)
    // Stories/Tasks en progreso → in_progress
    return isEpic ? 'pending' : 'in_progress'
  }
  if (lower.includes('review') || lower.includes('testing')) return 'in_progress'
  if (lower.includes('todo') || lower.includes('to do') ||
      lower.includes('open') || lower.includes('backlog'))     return 'pending'
  if (lower.includes('done') || lower.includes('closed') ||
      lower.includes('resolved'))                               return 'done'
  if (lower.includes('blocked') || lower.includes('impediment')) return 'blocked'
  return 'pending'
}

// ─── Compare local vs Jira ────────────────────────────────────────────────────

export async function compareStates(config, cwd = process.cwd()) {
  const features = await readList(cwd)
  const conflicts = []
  let cacheChanged = false

  for (const feature of features) {
    if (!feature.jira_id) continue

    let jiraTicket
    try {
      jiraTicket = await jira.getTicket(feature.jira_id)
    } catch {
      conflicts.push({
        id: feature.jira_id,
        local: feature.status,
        jira: 'NOT FOUND',
        conflict: true,
        error: 'Ticket not found in Jira',
      })
      continue
    }

    const jiraStatusName = jiraTicket.fields.status.name
    const ticketType = feature.ticket_type ?? 'Story'
    const normalizedJira = normalizeJiraStatus(jiraStatusName, config.jira.status_map, ticketType)
    const conflict = normalizedJira !== feature.status

    // `jira_status` es caché: una lectura real de Jira la refresca sin tocar
    // la fase local (`status`). Un fallback por comentario no llega aquí.
    if (feature.jira_status !== jiraStatusName) {
      feature.jira_status = jiraStatusName
      feature.last_synced = new Date().toISOString()
      cacheChanged = true
    }

    conflicts.push({
      id: feature.jira_id,
      name: feature.name,
      local: feature.status,
      jira: jiraStatusName,
      jiraNormalized: normalizedJira,
      jira_status_cache: feature.jira_status,
      conflict,
    })
  }

  if (cacheChanged) await writeList(features, cwd)
  return conflicts
}

// ─── Apply resolution ─────────────────────────────────────────────────────────

// Estado local → slot de transición Jira. Sin slot (el workflow puede no
// tenerlo por diseño) transition() deja comentario + avisa, sin romper.
const LOCAL_TO_SLOT = {
  spec_ready:  'in_review',
  in_progress: 'in_progress',
  done:        'done',
}

export async function applyResolution(conflictId, choice, config, cwd = process.cwd()) {
  const features = await readList(cwd)
  const idx = features.findIndex(f => f.jira_id === conflictId)
  if (idx === -1) throw new Error(`Feature not found for ${conflictId}`)

  const feature = features[idx]
  const timestamp = new Date().toISOString()
  let method = 'local'

  if (choice === 'L') {
    // Local wins → update Jira status via transition (slot real, no el
    // status local crudo: transition() solo entiende sus slots y caía
    // siempre a comentario).
    const { transition } = await import('./transitions.js')
    const slot = LOCAL_TO_SLOT[feature.status] ?? null
    const res = slot
      ? await transition(conflictId, slot, 'Sync: local state applied', cwd)
      : { method: 'comment_only' }
    if (!slot) {
      console.log(chalk.yellow(`  ⚠ ${conflictId} en "${feature.status}" no tiene transición Jira equivalente — dejando constancia en comentario.`))
      const jira = await import('./client.js')
      await jira.addComment(conflictId, `[harness] Sync: estado local "${feature.status}" (sin transición equivalente).`).catch(() => {})
      await appendHistory(`Sync ${conflictId}: [L] Local (${feature.status}) → Jira (comment_only, sin slot)`, cwd)
    } else {
      await appendHistory(
        `Sync ${conflictId}: [L] Local (${feature.status}) → Jira (${res.method})`,
        cwd
      )
    }
    method = slot ? res.method : 'comment_only'
    features[idx] = {
      ...feature,
      last_synced: timestamp,
      ...(res?.jira_status ? { jira_status: res.jira_status } : {}),
    }

  } else if (choice === 'J') {
    // Jira wins → update local state, pero respetando la regla de 1 solo in_progress
    const jiraTicket = await jira.getTicket(conflictId)
    const jiraStatusName = jiraTicket.fields.status.name
    const ticketType = feature.ticket_type ?? 'Story'
    let normalizedJira = normalizeJiraStatus(jiraStatusName, config.jira.status_map, ticketType)

    // Regla: solo 1 feature en in_progress. Si el estado objetivo es in_progress
    // y YA hay otra feature en in_progress (que no sea esta misma), mapear a
    // estado apropiado: Epics → pending, Stories → spec_ready (si discovery_done) o pending
    const otherInProgress = features.find(f => f.status === 'in_progress' && f.jira_id !== conflictId)
    if (normalizedJira === 'in_progress' && otherInProgress) {
      console.log(chalk.yellow(`  ⚠ ${conflictId}: Jira dice In Progress pero ${otherInProgress.jira_id} ya está in_progress.`))
      console.log(chalk.gray(`     Mapeando a estado apropiado en vez de in_progress.`))
      // Epics → pending (esperan descomposición)
      // Stories con discovery_done → spec_ready
      // Stories sin discovery_done → pending
      normalizedJira = feature.ticket_type?.toLowerCase() === 'epic' ? 'pending'
        : (feature.discovery_done ? 'spec_ready' : 'pending')
      console.log(chalk.gray(`     → ${normalizedJira}`))
    }

    features[idx] = { ...feature, status: normalizedJira, jira_status: jiraStatusName, last_synced: timestamp }
    await appendHistory(
      `Sync ${conflictId}: [J] Jira (${jiraStatusName} → ${normalizedJira}) applied locally`,
      cwd
    )
  }
  // [M] Manual: no automatic changes, user handles both sides

  await writeList(features, cwd)
  return { feature: features[idx], method }
}
