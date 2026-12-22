import simpleGit from 'simple-git'
import { readList } from './featureList.js'
import { readTicketState, ticketPhase } from './ticketState.js'
import { scanGitState } from '../git/doctor.js'

// Contexto único de ticket/branch. Evita que cada comando invente su propia
// noción de "ticket activo", "branch actual" o "puedo cambiar de rama".
//
// Regla:
// - mode 'auto': puede alinear la branch si es determinista y seguro.
// - mode 'require': el comando ejecuta código/artefactos del ticket; si la
//   branch no coincide, falla antes de ejecutar.
// - mode 'read': solo lectura; avisa pero no bloquea.
// - mode 'display': status/list; solo datos.

export async function resolveTicketContext({
  ticketId = null,
  cwd = process.cwd(),
  command = 'command',
} = {}) {
  const features = await readList(cwd).catch(() => [])
  const active = features.find(f => f.status === 'in_progress')
    ?? features.find(f => f.status === 'discovering')
    ?? null
  const requested = ticketId
    ? features.find(f => f.jira_id === ticketId || f.id === ticketId) ?? null
    : active
  const feature = requested

  const git = simpleGit(cwd)
  const isRepo = await git.checkIsRepo().catch(() => false)
  const currentBranch = isRepo
    ? (await git.revparse(['--abbrev-ref', 'HEAD']).catch(() => '')).trim() || null
    : null
  const branches = isRepo
    ? (await git.branchLocal().catch(() => ({ all: [] }))).all
    : []
  const status = isRepo ? await git.status().catch(() => null) : null
  const gitState = isRepo ? await scanGitState(cwd).catch(() => null) : null
  const state = feature ? await readTicketState(feature.jira_id, cwd).catch(() => null) : null
  const expectedBranch = feature?.jira_id ?? null
  const merge = state?.gates?.merge ?? {}
  // Cierre post-merge: el bookkeeping corre en main aunque el ticket siga
  // in_progress hasta marcar Done. No es un mismatch que deba bloquear.
  const isClosing = feature?.status === 'done' ||
    merge.merged === true || merge.phase === 'done' || merge.done === true

  return {
    cwd,
    command,
    feature,
    state,
    features,
    active,
    ticketId: feature?.jira_id ?? ticketId,
    currentBranch,
    expectedBranch,
    branchMatches: Boolean(currentBranch && expectedBranch && currentBranch === expectedBranch),
    branchExists: Boolean(expectedBranch && branches.includes(expectedBranch)),
    otherInProgress: active && active.jira_id !== feature?.jira_id ? active : null,
    gitState,
    dirtyPaths: status?.files?.map(f => f.path) ?? [],
    pausedFeatures: features.filter(f => f.status === 'paused'),
    isClosing,
  }
}

function block(message, hint = null) {
  return { ok: false, needsCheckout: false, warning: null, message, hint }
}

export function evaluateTicketContext(context, {
  mode = 'auto',
  allowOtherBranch = false,
} = {}) {
  const {
    command,
    feature,
    ticketId,
    currentBranch,
    expectedBranch,
    branchMatches,
    branchExists,
    otherInProgress,
    gitState,
  } = context ?? {}

  if (!feature || !expectedBranch) {
    if (mode === 'display' || mode === 'read') {
      return { ok: true, needsCheckout: false, warning: null, message: null, hint: null }
    }
    return block(
      `No hay ticket resoluble para ${command}.`,
      'Indica el TICKET-ID o arranca uno con harness start <TICKET-ID>.'
    )
  }

  if (context.isClosing) {
    return { ok: true, needsCheckout: false, warning: null, message: null, hint: null, closing: true }
  }

  if (!currentBranch) {
    return { ok: true, needsCheckout: false, warning: null, message: null, hint: null }
  }

  const mismatchWarning =
    `Estás en la branch ${currentBranch}; ${ticketId} vive en ${expectedBranch}.`

  if (branchMatches) {
    return { ok: true, needsCheckout: false, warning: null, message: null, hint: null }
  }

  if (mode === 'display') {
    return { ok: true, needsCheckout: false, warning: mismatchWarning, message: null, hint: null }
  }

  if (mode === 'read' || allowOtherBranch) {
    return {
      ok: true,
      needsCheckout: false,
      warning: mismatchWarning,
      message: null,
      hint: null,
    }
  }

  if (otherInProgress) {
    return block(
      `No se puede operar ${ticketId}: ${otherInProgress.jira_id} está in_progress.`,
      `Pausa ${otherInProgress.jira_id} primero: harness pause ${otherInProgress.jira_id}. ` +
      `Luego: harness resume ${ticketId}.`
    )
  }

  const gitProblems = []
  if (gitState?.mergeInProgress) gitProblems.push('merge en curso')
  if (gitState?.rebaseInProgress) gitProblems.push('rebase en curso')
  if (gitState?.cherryPickInProgress) gitProblems.push('cherry-pick en curso')
  if (gitState?.revertInProgress) gitProblems.push('revert en curso')
  if ((gitState?.unmerged ?? []).length > 0) {
    gitProblems.push(`archivos sin resolver: ${gitState.unmerged.join(', ')}`)
  }
  if (gitProblems.length > 0) {
    return block(
      `No se puede alinear ${ticketId}: ${gitProblems.join('; ')}.`,
      'Resuelve el estado de Git (o corre harness doctor --fix) y re-corre.'
    )
  }

  if (!branchExists) {
    return block(
      `No se puede alinear ${ticketId}: la branch ${expectedBranch} no existe en local.`,
      `Crea/recupera la branch ${expectedBranch} antes de operar el ticket.`
    )
  }

  if (mode === 'require') {
    return block(
      `El comando apunta a ${ticketId}, pero estás en la branch ${currentBranch}.`,
      `Para operar ${ticketId}: pausa el ticket actual si aplica y ejecuta ` +
      `harness resume ${ticketId}.`
    )
  }

  return {
    ok: true,
    needsCheckout: true,
    warning: mismatchWarning,
    message: null,
    hint: null,
  }
}

export function formatTicketBranchSummary(context, {
  ticketLabel = 'Ticket activo (harness)',
  allowMissingBranch = false,
  expectCheckout = false,
} = {}) {
  const lines = []
  lines.push(`  Branch actual:              ${context?.currentBranch ?? '(sin git)'}`)
  if (context?.feature) {
    const id = context.feature.jira_id
    lines.push(`  ${ticketLabel}: ${id}`)
    lines.push(`  Branch esperada para ${id}: ${id}${allowMissingBranch && !context.branchExists ? ' (se creará)' : ''}`)
    if (context.isClosing) {
      lines.push('  · Cierre en curso: el bookkeeping corre en la branch base.')
    } else if (allowMissingBranch && !context.branchExists) {
      lines.push('  · La branch del ticket todavía no existe; se creará al iniciar.')
    } else if (expectCheckout && !context.branchMatches) {
      lines.push('  · Se cambiará a la branch del ticket al iniciar.')
    } else {
      lines.push(context.branchMatches
        ? '  ✓ Estado consistente'
        : '  ⚠ Estado inconsistente: el ticket no coincide con la branch actual.')
    }
  } else {
    lines.push(`  ${ticketLabel}: (ninguno)`)
  }
  return lines.join('\n')
}

export async function ticketPhaseSummary(feature, cwd = process.cwd()) {
  const state = await readTicketState(feature.jira_id, cwd).catch(() => null)
  return state ? ticketPhase(state) : 'sin state.json'
}
