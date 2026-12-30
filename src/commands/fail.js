import inquirer from 'inquirer'
import chalk from 'chalk'
import ora from 'ora'
import fsExtra from 'fs-extra'
const { writeFile, readFile, pathExists, ensureDir } = fsExtra
import { join } from 'path'
import { loadConfig } from '../config/loader.js'
import { loadProjectTestCommand, qaRunner } from '../qa/testCommand.js'
import { initJiraClient, addComment, getTicket } from '../jira/client.js'
import { getActive, readList, blockFeature, getByJiraId, shouldSkipBlock } from '../state/featureList.js'
import { getLinkedTestCases, updateTestCaseStatus, markTcValidated, PASS_STATUSES } from '../jira/testCases.js'
import { blockTicket } from '../jira/labels.js'
import { createFailureBug, findParentOfTestCase, readFailDraft, validateFailDraft, parseFailRecordBug, resolveBugReuse, findOpenBugsForTestCase, updateFailRecordBug } from '../jira/bugs.js'
import { checkoutTicketBranch, logCheckout, restoreCurrentBranchStash } from '../git/branches.js'
import { appendHistory, writeCurrent, SESSION_BEHAVIOR, failRecordPath, ensureTicketDir } from '../state/progress.js'
import { resolveTicketContext, evaluateTicketContext } from '../state/ticketContext.js'
import { appendGraphifyContextToCurrent } from '../graphify/handoff.js'
import { hasMatrixCheck } from '../qa/matrixChecks.js'
import { hasInteractiveTTY, isNonInteractive } from '../cli/prompt.js'
import { trackCommand } from '../runtime/ticketTimeline.js'
import { formatFinding } from '../qa/reviewFindings.js'

// Flujo de fallo de test case: registra el Fail, crea Bug linkeado,
// bloquea el feature (protocolo R10.4), espera el fix del programador y lo
// valida con máquina. Solo los TCs automáticos esperan además el Pass en Jira
// y el reviewer en proceso; los manuales salen tras validar lo ejecutable
// para que el humano los re-ejecute en Jira sobre un fix real (nunca sobre
// nada). Cierre del loop: harness unblock <feature> → harness approve merge.
export function requireTestCaseId(testCaseId, interactive) {
  if (!testCaseId && !interactive) {
    return 'Se requiere el TC: harness fail <TEST-CASE-ID> + progress/<TICKET>/fails/<TEST-CASE-ID>.draft.json'
  }
  return null
}

// ─── Manual vs automático (puro, testeado) ───────────────────────────────────
// Jira manda (labels harness:tc-automated / harness:tc-manual); la matriz del
// padre es fallback por nombre (los TCs se crean como "[CATEGORÍA] <nombre>").
// Un manual con `check` se vuelve auto-verificable → espera como automático.
// Ante duda (sin labels ni match en matriz): esperar (conservador + aviso),
// nunca adivinar.
export function normalizeFailTestName(s) {
  return (s ?? '').replace(/^\[[^\]]+\]\s*/, '').toLowerCase().trim()
}

export function findMatrixTestForTC(parentMatrix, tcSummary) {
  const key = normalizeFailTestName(tcSummary)
  if (!key) return null
  for (const t of parentMatrix?.automated_tests ?? []) {
    if (normalizeFailTestName(t?.name) === key) return { test: t, category: 'automated' }
  }
  for (const t of parentMatrix?.manual_tests ?? []) {
    if (normalizeFailTestName(t?.name) === key) return { test: t, category: 'manual' }
  }
  return null
}

export function shouldWaitForFix({ isAutomated = false, isManual = false, matrixCategory = null, matrixHasCheck = false } = {}) {
  if (isAutomated) return { wait: true, reason: 'automated-label' }
  if (matrixHasCheck) return { wait: true, reason: 'matrix-check' }
  if (matrixCategory === 'automated') return { wait: true, reason: 'matrix-automated' }
  if (isManual || matrixCategory === 'manual') return { wait: false, reason: 'manual' }
  return { wait: true, reason: 'unknown' }
}

// ─── Actividad del repo entre beats (puro, testeado) ─────────────────────────
// Un árbol sucio estático no prueba trabajo en vivo: lo que importa es la
// EVOLUCIÓN (el fingerprint moviéndose entre beats). El heartbeat la reporta
// y avisa estancamiento en vez de dejar adivinar.
export function nextRepoBeat(prev, fp, nowMs) {
  const count = fp ? fp.split('|').filter(Boolean).length : 0
  const changed = fp !== prev.fp
  return { fp, count, changed, lastChangeMs: changed ? nowMs : prev.lastChangeMs }
}

// ─── Baseline + evidencia del registro (puros, testeados) ────────────────────
// El registro es el token de reanudación entre fases: la fase 1 persiste el
// fingerprint base y la fase 2 compara contra él sin pedir nada nuevo.
export function parseFailRecordBaseline(md) {
  const m = /^- \*\*Baseline:\*\* (\S+)/m.exec(md ?? '')
  return m ? m[1] : null
}

export function setFailRecordBaseline(md, fp) {
  const line = `- **Baseline:** ${fp}`
  if (/^- \*\*Baseline:\*\* \S+/m.test(md ?? '')) {
    return (md ?? '').replace(/^- \*\*Baseline:\*\* \S+/m, line)
  }
  return `${md ?? ''}`.trimEnd() + `\n${line}\n`
}

export function parseFailRecordEvidence(md) {
  if (!md) return null
  const get = (k) => {
    const m = new RegExp(`^- \\*\\*${k}:\\*\\* (.*)$`, 'm').exec(md)
    return m ? m[1].trim() : ''
  }
  const reason = get('Motivo')
  if (!reason) return null
  return { reason, actual: get('Actual') || reason, environment: get('Entorno') || '' }
}
// ─── Modo de entrada (puro, testeado) ─────────────────────────────────────────
// El estado del TC en Jira decide el modo; el registro distingue fresco de
// re-run. Centraliza lo que antes estaba disperso (confirmación de
// regresión, reuse de Bug, bloqueo): un solo punto de decisión.
export function decideFailEntry({ recordExists = false, tcPass = false } = {}) {
  if (!recordExists && !tcPass) return 'fresh'
  if (!recordExists && tcPass) return 'fresh-regresion'
  if (recordExists && !tcPass) return 'continue-open'
  return 'validate-only'
}

// ─── Resultado de fase 2 (puro, testeado) ────────────────────────────────────
// Decide la ruta solo con evidencia verificada (máquina + Jira), nunca con
// movimiento del repo: el fix puede ser anterior a la foto del registro.
export function decidePhase2Outcome({ machineRan, machineOk, isManual, jiraDone } = {}) {
  if (machineRan && !machineOk) return 'machine-rejected'
  if (isManual) return jiraDone ? 'manual-validated' : 'manual-pending-human'
  return jiraDone ? 'auto-advance-reviewer' : 'auto-pending-pass'
}

// Evidencia pasada por flags (alternativa al draft). Puro y testeable.
export function evidenceFromOptions(options = {}) {
  const reason = String(options.reason ?? '').trim()
  if (!reason) return null
  return validateFailDraft({
    reason,
    actual: options.actual,
    environment: options.environment,
    proceed: options.proceed === true,
  })
}

export async function failCommand(testCaseId = null, options = {}) {
  const cwd = process.cwd()

  const { harness, mcp } = await loadConfig(cwd)
  initJiraClient(mcp)

  // El líder presenta el menú de OpenCode y pasa flags/draft. Con TTY también
  // se puede preguntar; sin TTY no se bloquea la ruta explícita.
  const explicitNonInteractive = isNonInteractive(options)
  const interactive = !explicitNonInteractive && hasInteractiveTTY()
  // fastPhases se define más abajo (7c): sin TTY ni worker spawneado, fases
  // rápidas encadenadas por re-runs en vez de waits que el runner mataría.
  // NOTA: aquí solo existe `testCaseId` (parámetro). `tcId` se declara abajo;
  // usarlo aquí es TDZ y revienta siempre (bug 1.11.2).
  const missingArg = requireTestCaseId(testCaseId, interactive)
  if (missingArg) {
    console.log(chalk.red(`\n${missingArg}\n`))
    process.exit(1)
  }

  // ── 1. Resolver TC + padre ───────────────────────────────────────────────
  let tcId = testCaseId
  let parentId = null
  let tcSummary = ''
  let tcStatus = ''
  let draft = null

  // Fase 2 detectada: el registro ya trae baseline (re-run de validación).
  // Su evidencia manda y no se exige draft fresco para solo validar.
  // Prevención: un registro heredado (sin baseline) con evidencia también
  // reutiliza su evidencia en vez de abortar exigiendo draft.
  let phase2Baseline = null
  let hasFreshDraft = false
  if (!interactive) {
    const fromFlags = evidenceFromOptions(options)
    if (fromFlags) {
      draft = fromFlags
      hasFreshDraft = true
      console.log(chalk.gray('  ○ Evidencia tomada de flags (--reason/--actual/--environment)'))
    } else {
      try {
        draft = await readFailDraft(tcId, cwd)
        hasFreshDraft = true
      } catch (err) {
        const { findFailRecord } = await import('../state/progress.js')
        const found = await findFailRecord(tcId, cwd)
        const existing = found ? await readFile(found.recordPath, 'utf8').catch(() => null) : null
        phase2Baseline = existing ? parseFailRecordBaseline(existing) : null
        const ev = existing ? parseFailRecordEvidence(existing) : null
        if (!phase2Baseline && !ev) {
          console.log(chalk.red(`\n${err.message}\n`))
          process.exit(1)
        }
        draft = {
          reason: ev?.reason ?? 're-validación (ver registro)',
          actual: ev?.actual ?? ev?.reason ?? 're-validación (ver registro)',
          environment: ev?.environment ?? '',
          proceed: true,
        }
        console.log(chalk.gray(
          phase2Baseline
            ? `  ○ Re-run de validación (baseline en registro) — evidencia del registro, sin draft`
            : `  ○ Registro heredado sin baseline — evidencia del registro, sin draft (se persiste foto y se valida)`
        ))
      }
    }
  }

  if (tcId) {
    const features = await readList(cwd)
    parentId = String(options.parent ?? '').trim() || findParentOfTestCase(features, tcId)
  } else {
    const active = await getActive(cwd)
    if (!active) {
      console.log(chalk.red('\nSin feature activo ni TC indicado. Usa: harness fail <TEST-CASE-ID>\n'))
      process.exit(1)
    }
    parentId = active.jira_id
    const linked = await getLinkedTestCases(parentId).catch(() => [])
    if (linked.length === 0) {
      console.log(chalk.yellow(`\n${parentId} no tiene test cases linkeados en Jira.\n`))
      process.exit(1)
    }
    const { choice } = await inquirer.prompt([{
      type: 'list', name: 'choice',
      message: '¿Qué test case falló?',
      choices: linked.map(t => ({
        name: `${t.id} — ${t.summary} (${t.status})`,
        value: t.id,
      })),
    }])
    tcId = choice
  }

  const listedParent = parentId
  if (!parentId) {
    const active = await getActive(cwd)
    parentId = active?.jira_id
  }
  if (!parentId) {
    console.log(chalk.red(`\nNo se pudo determinar el feature padre de ${tcId}.\n`))
    process.exit(1)
  }
  trackCommand('fail', parentId, cwd)
  // Modo de entrada: se lee el registro una vez y decide el resto del flujo
  // (Bug, bloqueo, validación) desde este punto.
  const failRecordPathEarly = failRecordPath(cwd, parentId, tcId)
  const recordPrevEarly = await readFile(failRecordPathEarly, 'utf8').catch(() => '')
  // Provisional sin estado Jira (tcPass se confirma tras leer el TC).
  let entryMode = decideFailEntry({ recordExists: recordPrevEarly.trim().length > 0, tcPass: false })
  if (!listedParent) {
    // El TC no está en test_cases de nadie: el fallback al activo puede ser
    // otro ticket (ej. spec_ready más reciente) y bloquear al equivocado
    if (!interactive) {
      console.log(chalk.red(`\n${tcId} no está registrado en test_cases de ningún feature. Sin menú interactivo se aborta: verifica el padre (${parentId} asumido).\n`))
      process.exit(1)
    }
    const { okParent } = await inquirer.prompt([{
      type: 'confirm', name: 'okParent',
      message: `${tcId} no está registrado en test_cases. ¿Usar ${parentId} como padre?`,
      default: false,
    }])
    if (!okParent) {
      console.log(chalk.gray('\nCancelado.\n'))
      return
    }
  }
  // El fail escribe estado/archivos del padre: auto-checkout como el resto.
  // checkoutTicketBranch restaura el trabajo pendiente de la rama destino.
  const context = await resolveTicketContext({ ticketId: parentId, cwd, command: 'fail' })
  const guard = evaluateTicketContext(context, { mode: 'auto' })
  if (!guard.ok) {
    console.log(chalk.red(`\n✗ ${guard.message}`))
    if (guard.hint) console.log(chalk.yellow(`  ${guard.hint}\n`))
    process.exit(1)
  }
  if (guard.warning) console.log(chalk.yellow(`  ⚠ ${guard.warning}`))
  await restoreCurrentBranchStash(cwd).catch(() => {})
  try {
    logCheckout(await checkoutTicketBranch(parentId, cwd, null, harness.project?.base_branch))
  } catch (err) {
    console.log(chalk.red(`\n✗ No se pudo cambiar a la branch ${parentId}: ${err.message}`))
    console.log(chalk.yellow('  Guarda o commitea tus cambios y re-corre.\n'))
    process.exit(1)
  }

  // El TC manda en Jira: si fue borrado allá, abortar claro en vez de operar
  // sobre un fantasma (lo local es caché). Red caída también aborta: sin suponer.
  try {
    await getTicket(tcId)
  } catch (err) {
    const st = err.response?.status
    if (st === 404 || /status code 404/.test(err.message)) {
      console.log(chalk.red(`\n✗ ${tcId} no existe en Jira (¿borrado?). Limpia progress/${parentId}/fails/${tcId}.md y test_cases, y re-corre.\n`))
    } else {
      console.log(chalk.red(`\n✗ No se pudo verificar ${tcId} en Jira: ${err.message}\n`))
    }
    process.exit(1)
  }

  // Estado actual del TC (best-effort: si no se puede leer, se sigue).
  // Los labels determinan manual vs automático (Jira manda).
  let tcIsAutomated = false
  let tcIsManual = false
  try {
    const linked = await getLinkedTestCases(parentId)
    const found = linked.find(t => t.id === tcId)
    if (found) {
      tcSummary = found.summary ?? ''
      tcStatus = found.status ?? ''
      tcIsAutomated = found.isAutomated === true
      tcIsManual = found.isManual === true
    }
  } catch { /* best-effort */ }

  // Fuente de verdad del fallo: Bug + registro + bloqueo, NUNCA el status del
  // TC en Jira (hay workflows sin estado Fail — el CLI debe funcionar igual).
  // El modo de entrada ya es definitivo con el estado leído: el Pass/Done es
  // señal esperada en validate-only, regresión a confirmar solo en fresco.
  entryMode = decideFailEntry({
    recordExists: recordPrevEarly.trim().length > 0,
    tcPass: Boolean(tcStatus) && PASS_STATUSES.includes(tcStatus),
  })
  if (entryMode === 'validate-only') {
    console.log(chalk.gray(`  ○ ${tcId} en "${tcStatus}" = señal esperada — solo validación, sin Bug ni bloqueo nuevos`))
    const parentFeatureNow = await getByJiraId(parentId, cwd).catch(() => null)
    const recordBugEarly = parseFailRecordBug(recordPrevEarly)
    // Regla: ticket bloqueado → SOLO contexto al registro, jamás validación
    // automática. Sin actualización no se avanza: primero se desbloquea por
    // seguridad del proceso.
    if (parentFeatureNow?.status === 'blocked') {
      let extra = ''
      if (!interactive && hasFreshDraft && draft?.reason) {
        extra = `- **Actualización:** ${draft.actual ?? draft.reason}\n- **Entorno:** ${draft.environment || 'No especificado.'}`
      } else if (interactive) {
        const { ctx } = await inquirer.prompt([{
          type: 'input', name: 'ctx',
          message: 'Ticket bloqueado — solo se añade contexto al registro (enter para omitir):',
          default: '',
        }])
        if (ctx.trim()) extra = `- **Actualización:** ${ctx.trim()}`
      }
      if (extra) {
        await ensureDir(join(cwd, 'progress', parentId, 'fails'))
        await writeFile(failRecordPathEarly, `${recordPrevEarly.trimEnd()}\n\n${extra}\n- _Contexto: ${new Date().toISOString()}_`, 'utf8')
        console.log(chalk.gray(`  ○ Contexto anexado a progress/${parentId}/fails/${tcId}.md (sin validar — ticket bloqueado)`))
      }
      console.log(chalk.yellow(`\n  ${parentId} sigue bloqueado — por seguridad, primero: harness unblock ${parentId}\n`))
      return
    }
    // Ticket desbloqueado + actualización → validar el fix y cerrar los TCs.
    // El cierre ocurre aquí, antes del merge — el merge solo verifica.
    const m2 = await runMachineChecks()
    const [bugNow, tcNow] = await Promise.all([
      recordBugEarly ? getTicket(recordBugEarly).catch(() => null) : Promise.resolve(null),
      getTicket(tcId).catch(() => null),
    ])
    const doneNow = PASS_STATUSES.includes(bugNow?.fields?.status?.name ?? '') ||
      PASS_STATUSES.includes(tcNow?.fields?.status?.name ?? '')
    if (m2.ranAny && !m2.ok) {
      await finishManual(m2)
      return
    }
    if (doneNow) {
      const marked = await markTcValidated(tcId, `[harness:fail] Fix validado tras unblock — cierre pre-merge`)
      console.log(chalk.green(`\n  ✓ ${tcId} validado${marked.status ? ` → ${marked.status} en Jira` : ' (sin transición disponible — verifícalo en Jira)'} — corre: harness approve merge\n`))
      return
    }
    console.log(chalk.cyan(`  TC en "${tcStatus}" — re-ejecuta ${tcId} en Jira → Pass, luego: harness fail ${tcId} (cierra) → harness approve merge\n`))
    return
  } else if (entryMode === 'fresh-regresion') {
    if (!interactive && !draft?.proceed) {
      console.log(chalk.yellow(`\n${tcId} está en "${tcStatus}". Sin menú interactivo se aborta: agrega "proceed": true al draft para regresión.\n`))
      return
    }
    if (interactive) {
      const { proceed } = await inquirer.prompt([{
        type: 'confirm', name: 'proceed',
        message: `${tcId} está en "${tcStatus}". ¿Registrar fallo de todos modos (regresión)?`,
        default: false,
      }])
      if (!proceed) {
        console.log(chalk.gray('\nCancelado.\n'))
        return
      }
    }
  }

  // ── 2. Evidencia ─────────────────────────────────────────────────────────
  console.log(chalk.cyan(`\n── Registrando fallo de ${tcId} (padre ${parentId}) ──\n`))
  let evidence = draft
    ? { reason: draft.reason, actual: draft.actual, environment: draft.environment }
    : null
  if (interactive) {
    evidence = await inquirer.prompt([
      { type: 'input', name: 'reason', message: 'Motivo del fallo:', validate: v => v.trim().length > 0 || 'Requerido' },
      { type: 'input', name: 'actual', message: 'Comportamiento actual (Enter = mismo motivo):' },
      { type: 'input', name: 'environment', message: 'Entorno (Enter = omitir):' },
    ])
    if (!evidence.actual.trim()) evidence.actual = evidence.reason.trim()
  }

  // ── 3. Marcar Fail en Jira (best-effort: hay workflows sin ese estado,
  // ej. solo In Progress/Done — el fallo vive en Bug + registro + bloqueo) ──
  try {
    const st = await updateTestCaseStatus(tcId, 'Fail', `[harness:fail] ${evidence.reason} | Actual: ${evidence.actual}`)
    if (st.transitioned) {
      console.log(chalk.green(`  ✓ ${tcId} en Fail en Jira`))
    } else {
      console.log(chalk.gray(`  ○ Tu workflow no tiene transición a Fail — el fallo queda en Bug + comentario + registro`))
    }
  } catch (err) {
    console.log(chalk.yellow(`  ⚠ No se pudo actualizar ${tcId}: ${err.message} (sigo con el Bug)`))
  }

  // ── 4. Bug: Jira manda ───────────────────────────────────────────────────
  // Orden: bug bloqueante activo del padre (abierto) → bugs ABIERTOS que
  // trackean HOY este TC → bug abierto del registro → crear (solo si el modo
  // lo permite: en validate-only jamás nace un bug). Sin esto se duplicaba
  // (casos PRYE9Q2-220/221/222/223/224).
  const failRecordFile = failRecordPath(cwd, parentId, tcId)
  let bugKey = null
  const recordPrev = await pathExists(failRecordFile)
    ? await readFile(failRecordFile, 'utf8').catch(() => '')
    : ''
  const recordBug = parseFailRecordBug(recordPrev)
  const parentFeatureForBug = await getByJiraId(parentId, cwd).catch(() => null)
  if (parentFeatureForBug?.status === 'blocked' && parentFeatureForBug?.jira_bug_id) {
    try {
      const activeT = await getTicket(parentFeatureForBug.jira_bug_id)
      if (!PASS_STATUSES.includes(activeT?.fields?.status?.name ?? '')) {
        bugKey = parentFeatureForBug.jira_bug_id
        console.log(chalk.gray(`  ○ ${parentId} ya bloqueado por bug abierto ${bugKey} — reutilizando (sin duplicar)`))
      }
    } catch { /* best-effort: se sigue con las demás fuentes */ }
  }
  const linkedOpen = bugKey ? [] : await findOpenBugsForTestCase(tcId).catch(() => [])
  if (!bugKey && linkedOpen.length === 0 && recordBug) {
    let prevDone = false
    let prevDeleted = false
    let prevUnknown = false
    try {
      const prevT = await getTicket(recordBug)
      prevDone = PASS_STATUSES.includes(prevT?.fields?.status?.name ?? '')
    } catch (err) {
      const st = err.response?.status
      if (st === 404 || /status code 404/.test(err.message)) prevDeleted = true
      else prevUnknown = true
    }
    if (prevUnknown) {
      console.log(chalk.red(`\n✗ No se pudo verificar ${recordBug} en Jira — sin adivinar: verifica conexión o limpia el registro y re-corre.\n`))
      process.exit(1)
    }
    const decision = resolveBugReuse({ recordBug, recordBugDone: prevDone, recordBugDeleted: prevDeleted })
    if (decision.action === 'reuse') {
      bugKey = decision.bugKey
      console.log(chalk.gray(`  ○ Bug ${bugKey} sigue abierto en Jira — reutilizando (sin duplicar)`))
    } else if (decision.reason === 'deleted') {
      console.log(chalk.yellow(`  ○ Bug ${recordBug} eliminado en Jira — creando nuevo tras verificar que nada lo trackea`))
    } else if (entryMode === 'validate-only') {
      console.log(chalk.gray(`  ○ Bug ${recordBug} ya resuelto y TC cerrado — solo validación, sin bug nuevo`))
    } else {
      console.log(chalk.gray(`  ○ Bug ${recordBug} ya resuelto — registrando recurrencia como bug nuevo`))
    }
  } else if (linkedOpen.length > 0) {
    const decision = resolveBugReuse({ jiraOpenBugs: linkedOpen })
    bugKey = decision.bugKey
    console.log(chalk.gray(`  ○ Jira ya trackea ${tcId} con bug abierto ${bugKey} — reutilizando (sin duplicar)`))
    if (decision.extra?.length) console.log(chalk.gray(`    (+${decision.extra.length} más: ${decision.extra.join(', ')})`))
  }

  if (!bugKey) {
    if (entryMode === 'validate-only') {
      bugKey = recordBug
      console.log(chalk.gray(`  ○ Re-validación sobre cierre existente — sin bug nuevo`))
    } else {
      const spinner = ora('Creando Bug en Jira...').start()
      try {
        bugKey = await createFailureBug({ parentId, tcId, tcSummary, evidence })
        spinner.succeed(`Bug creado: ${bugKey}`)
      } catch (err) {
        spinner.fail(`No se pudo crear el Bug: ${err.message}`)
        process.exit(1)
      }
      await addComment(tcId, `[harness:fail] Bug creado: ${bugKey}. Motivo: ${evidence.reason}`).catch(() => {})
    }
  }

  // ── 5. Registro local de evidencia ───────────────────────────────────────
  await ensureDir(join(cwd, 'progress', parentId, 'fails'))
  if (!await pathExists(failRecordFile)) {
    const failRecord =
      `# Fail: ${tcId}\n\n` +
      `- **Padre:** ${parentId}\n- **Bug:** ${bugKey}\n- **Motivo:** ${evidence.reason}\n` +
      `- **Actual:** ${evidence.actual}\n- **Entorno:** ${evidence.environment || 'No especificado.'}\n\n` +
      `_Registrado: ${new Date().toISOString()}_\n`
    await writeFile(failRecordFile, failRecord, 'utf8')
  } else {
    // La cabecera debe apuntar al bug vigente: si se creó uno nuevo, el viejo
    // quedaría como referencia para siempre y el próximo re-run lo reviviría.
    // Sin bug vigente (solo-validación sin cabecera parseable) no se toca.
    const prev = await readFile(failRecordFile, 'utf8').catch(() => '')
    const synced = bugKey ? updateFailRecordBug(prev, bugKey) : prev
    await writeFile(failRecordFile, synced.trimEnd() + `\n\n- Re-registrado: ${new Date().toISOString()} (bug ${bugKey ?? 'sin cambio'})\n`, 'utf8')
  }

  // ── 6. Bloquear feature (protocolo R10.4) ────────────────────────────────
  // Idempotente: si ya está blocked por este mismo bug (re-run), continuar.
  // En validate-only no se toca el bloqueo: no hay fallo abierto que cubrir.
  // Si está blocked por OTRO bug (duplicado histórico), re-apuntar al actual
  // y dejar constancia en el viejo en vez de morir con transición inválida.
  const curFeature = await getByJiraId(parentId, cwd)
  if (entryMode === 'validate-only') {
    console.log(chalk.gray(`  ○ Sin bloqueo nuevo: re-validación sobre cierre existente (estado: ${curFeature?.status ?? '?'})`))
  } else if (shouldSkipBlock(curFeature, bugKey)) {
    console.log(chalk.gray(`  ○ ${parentId} ya bloqueado por bug ${bugKey} — continuando`))
  } else {
    const prevBug = curFeature?.status === 'blocked' ? curFeature?.jira_bug_id : null
    try {
      await blockTicket(parentId, `Test case ${tcId} en Fail — bug ${bugKey}`)
      await blockFeature(parentId, `Test case ${tcId} en Fail`, bugKey, cwd)
      console.log(chalk.red(`  ⊘ ${parentId} bloqueado (bug ${bugKey})`))
      if (prevBug && prevBug !== bugKey) {
        await addComment(prevBug, `[harness:fail] Superado por ${bugKey} para ${tcId} — ver ese bug.`).catch(() => {})
        console.log(chalk.gray(`  ○ Bug previo ${prevBug} marcado como superado por ${bugKey}`))
      }
    } catch (err) {
      console.log(chalk.yellow(`  ⚠ No se pudo bloquear ${parentId}: ${err.message}`))
      console.log(chalk.yellow(`  El Bug ${bugKey} quedó registrado; ajusta el estado y re-corre.\n`))
      process.exit(1)
    }
  }

  // ── 7. Handoff al implementador para el fix ──────────────────────────────
  await writeCurrent(
    SESSION_BEHAVIOR +
    `# Current Task: Bugfix ${bugKey}\n\n` +
    `**Ticket:** ${parentId} (bloqueado por fallo de ${tcId})\n\n` +
    `Arregla el bug descrito en ${bugKey} para que ${tcId} pase.\n\n` +
    `## Input\n` +
    `- Check: \`progress/${parentId}/roast.md\` — si existe, léelo PRIMERO como contexto prioritario\n` +
    `- Read: \`progress/${parentId}/fails/${tcId}.md\` (evidencia)\n` +
    `- Jira: bug ${bugKey} + test case ${tcId}\n` +
    `- Read: \`progress/${parentId}/specs/requirements.md\` (si existe)\n` +
    `- Read: \`progress/${parentId}/qa_matrix.json\` (si existe: tests que deben seguir pasando)\n\n` +
    `## Output\n` +
    `- Fix IMPLEMENTADO de verdad: ejecuta el DDL/comandos con tus\n` +
    `  herramientas, re-corre el query o test que fallaba y compruébalo\n` +
    `  con tus ojos antes de decir que está listo (lo escrito no cuenta,\n` +
    `  lo ejecutado sí: el CLI valida por exit codes y el humano re-verifica)\n` +
    `- Escribir \`progress/${parentId}/impl.json\` con:\n` +
    `  files_modified: ["ruta/archivo1", "ruta/archivo2"]  # OBLIGATORIO: código/config/migraciones + TODOS los archivos bajo \`progress/${parentId}/\` que creaste o modificaste (sin excepciones)\n` +
    `  tests_run: [{name, status, jira_test_case_id}]\n\n` +
    `## Cierre del loop\n` +
    `1. Re-ejecutar el test manual ${tcId} en Jira → Pass\n` +
    `2. Run: \`harness unblock ${parentId}\`\n` +
    `3. Run: \`harness approve merge\`\n\n` +
    `Follow the programador role instructions in .harness/agents/prompts/programador.md\n`,
    cwd
  )
  await appendGraphifyContextToCurrent(parentId, cwd).catch(() => false)
  await appendHistory(`[harness fail] ${tcId} en Fail | bug ${bugKey} | ${parentId} bloqueado | ${evidence.reason}`, cwd)

  console.log(chalk.cyan(`\n→ Instrucciones del fix escritas en progress/current.md — el programador ya puede tomarlo`))

  // ── 7b. Helpers de espera/validación (compartidos manual + automático) ──
  const sleep = (ms) => new Promise(r => setTimeout(r, ms))
  const WAIT_MS = 30 * 60 * 1000
  const { default: simpleGit } = await import('simple-git')
  const fingerprint = async () => {
    try {
      const st = await simpleGit(cwd).status()
      return [...(st.modified ?? []), ...(st.created ?? []), ...(st.deleted ?? []),
        ...(st.not_added ?? [])].sort().join('|')
    } catch { return null }
  }
  const fileSig = async (p) => {
    try {
      const s = await fsExtra.stat(p)
      return `${s.mtimeMs}:${s.size}`
    } catch { return null }
  }
  const waitForRepoChange = async (base) => {
    if (base === null) {
      console.log(chalk.yellow(`  ⚠ Sin git para detectar el fix — continúo sin espera de cambios`))
      return true
    }
    // El base se toma post-handoff: la suciedad previa es línea base, solo un
    // cambio NUEVO dispara. Y el heartbeat reporta EVOLUCIÓN (no suciedad
    // estática): si el repo no se mueve, se ve y se avisa en vez de adivinar.
    const t0 = Date.now()
    let lastBeat = 0
    let beat = nextRepoBeat({ fp: null, lastChangeMs: t0 }, base, t0)
    const STALE_MS = 5 * 60 * 1000
    for (;;) {
      const curr = await fingerprint()
      beat = nextRepoBeat(beat, curr, Date.now())
      if (curr !== base) return true
      if (Date.now() - t0 >= WAIT_MS) break
      await sleep(10_000)
      const elapsed = Date.now() - t0
      if (elapsed - lastBeat >= 60_000) {
        lastBeat = elapsed
        const idleSec = Math.round((Date.now() - beat.lastChangeMs) / 1000)
        const stale = Date.now() - beat.lastChangeMs >= STALE_MS
        console.log(chalk.gray(
          `  … ${Math.round(elapsed / 1000)}s esperando al programador ` +
          `(repo: ${beat.count} archivo(s) tocados, último cambio hace ${idleSec}s)` +
          (stale ? ` ⚠ sin movimiento — ¿sigue corriendo el programador?` : ``)
        ))
      }
    }
    // Sin TTY el proceso no lo sostiene nadie en la misma terminal: un solo
    // budget y mensaje de re-ejecución (en la misma sesión opencode la fase
    // rápida ya retornó antes de llegar aquí).
    if (!interactive) {
      console.log(chalk.yellow(`\n  ⏱ Sin cambios del programador en 30 min — re-corre: harness fail ${tcId}\n`))
      return false
    }
    const { again } = await inquirer.prompt([{
      type: 'confirm', name: 'again',
      message: '¿Seguir esperando cambios del programador?',
      default: true,
    }])
    if (!again) return false
    return waitForRepoChange(await fingerprint())
  }

  // Verificación MÁQUINA (determinística, exit codes): Playwright del feature
  // si existe + harness.qa.test_command si está configurado + matrix checks
  // del padre. Sin ninguno, se avisa. Esto es prueba real, no criterio de nadie.
  async function runMachineChecks() {
    const findings = []
    let ranAny = false
    if (await pathExists(join(cwd, 'progress', parentId, 'playwright'))) {
      ranAny = true
      console.log(chalk.cyan(`  ▶ Verificación máquina: Playwright...`))
      const { runPlaywrightTests } = await import('../qa/playwright.js')
      const pw = await runPlaywrightTests(parentId, { headless: true }, cwd)
        .catch(err => ({ failed: 1, tests: [], exitCode: 127, error: err.message ?? String(err) }))
      const failedTests = (pw.tests ?? []).filter(t => t.status !== 'passed')
      if ((pw.failed ?? 0) > 0 || (pw.exitCode ?? 1) !== 0) {
        findings.push(`Playwright: ${pw.failed ?? '?'} fallido(s)` +
          (failedTests.length ? `: ${failedTests.map(t => t.name).join(', ')}` : '') +
          (pw.error ? ` (${pw.error})` : ''))
      } else {
        console.log(chalk.green(`  ✓ Playwright: ${pw.passed ?? 0} passed`))
      }
    }
    const harnessConfig = (await loadConfig(cwd).catch(() => null))?.harness
    const cmd = await loadProjectTestCommand({
      flag: options.testCommand,
      config: qaRunner(harnessConfig).command,
      cwd,
      ticketId: parentId,
    })
    if (cmd) {
      ranAny = true
      console.log(chalk.cyan(`  ▶ Verificación máquina: ${cmd}`))
      const { runShellCommand } = await import('../qa/shell.js')
      const res = await runShellCommand(cmd, cwd)
      if (res.code !== 0) {
        findings.push(`test_command falló (código ${res.code}): ${cmd}\n${res.output.slice(-1500)}`)
      } else {
        console.log(chalk.green(`  ✓ test_command pasó`))
      }
    }
    // Checks por test de la matriz del padre (misma fusión: exit ≠ 0 = fail)
    try {
      const { readOutput } = await import('../state/progress.js')
      const parentMatrix = await readOutput('qa', parentId, cwd).catch(() => null)
      if (parentMatrix) {
        const { runMatrixChecks } = await import('../qa/matrixChecks.js')
        const mc = await runMatrixChecks(parentMatrix, cwd)
        if (mc.ranAny) {
          ranAny = true
          if (mc.failed > 0) findings.push(...mc.errors.map(e => e.slice(0, 1500)))
          else console.log(chalk.green(`  ✓ matrix checks pasaron`))
        }
      }
    } catch { /* best-effort: la matriz no bloquea por error de lectura */ }
    if (!ranAny) console.log(chalk.gray(`  ○ Sin checks máquina (sin Playwright ni qa.test_command ni matrix checks)`))
    return { ranAny, ok: findings.length === 0, findings }
  }

  // Cierre manual compartido (7d y fase 2): reporta máquina y, salvo Done ya
  // marcado en Jira, suelta al humano a re-ejecutar sobre el fix. Una sola
  // ronda: el rojo itera con re-runs (reutilizan el bug), nunca con waits.
  async function finishManual(pre, jiraDone = false) {
    if (!pre.ranAny) {
      console.log(chalk.gray(`  ○ Sin checks máquina para este fix — la validación es el humano en Jira`))
    } else if (!pre.ok) {
      console.log(chalk.red(`\n  ✗ Verificación máquina rechaza el fix — vuelve al programador:\n`))
      for (const f of pre.findings) console.log(chalk.red(`  - ${f.split('\n')[0]}`))
      await appendHistory(`[harness fail] máquina rechazó fix de ${bugKey}: ${pre.findings.join(' | ').slice(0, 300)}`, cwd)
      console.log(chalk.cyan(`\n  Corrige y re-corre: harness fail ${tcId} (reutiliza el bug)\n`))
      return
    } else {
      console.log(chalk.green(`  ✓ Verificación máquina pasó`))
    }
    if (jiraDone) {
      console.log(chalk.green(`\n  ✓ ${tcId} en Done en Jira — fix validado — corre: harness unblock ${parentId} → harness approve merge\n`))
      return
    }
    console.log(chalk.cyan(`  TC manual — re-ejecuta ${tcId} en Jira → Pass, luego: harness unblock ${parentId} → harness approve merge\n`))
  }

  // Intento de spawn ANTES de decidir: si hay worker headless en background,
  // los waits acotados tienen sentido; si no lo hay y no hay TTY, retener es
  // morir por timeout del runner — fases rápidas encadenadas por re-runs.
  // Decisión automática, cero marcadores y cero config.
  const { maybeSpawnAgent: spawnFix } = await import('../agents/runner.js')
  const spawnRes = await spawnFix({ cwd, timeoutMs: WAIT_MS, role: 'programador', phase: 'implementation' })
  const fastPhases = !interactive && !spawnRes.spawned

  // Manual vs automático: el humano re-ejecuta el manual en Jira, pero SOBRE
  // un fix que ya existe (esperar el fix es obligatorio en ambos modos).
  // Jira manda (labels); la matriz del padre es fallback por nombre; un
  // manual con `check` espera como automático. Ante duda: esperar (aviso).
  const { readOutput: readQaOutput } = await import('../state/progress.js')
  const parentMatrixForWait = await readQaOutput('qa', parentId, cwd).catch(() => null)
  const matrixHit = findMatrixTestForTC(parentMatrixForWait, tcSummary)
  const waitMode = shouldWaitForFix({
    isAutomated: tcIsAutomated,
    isManual: tcIsManual,
    matrixCategory: matrixHit?.category ?? null,
    matrixHasCheck: hasMatrixCheck(matrixHit?.test),
  })

  // ── 7c/7d rápido (sin TTY ni worker: fases rápidas, jamás retener) ──────────
  // Fase 1 (sin baseline): registra + persiste la foto y CONTINÚA a
  // validación en este mismo run (antes salía y el siguiente run con el fix
  // ya incluido caía en "sin cambios" eternamente). Sin git no hay foto:
  // se valida igual por máquina + Jira. La falta de movimiento nunca
  // bloquea: el fix puede ser anterior a la foto; deciden máquina y Jira.
  if (fastPhases && !phase2Baseline) {
    const base = await fingerprint()
    if (base !== null) {
      const recPath = failRecordPath(cwd, parentId, tcId)
      await ensureDir(join(cwd, 'progress', parentId, 'fails'))
      const prev = await readFile(recPath, 'utf8').catch(() => '')
      await writeFile(recPath, setFailRecordBaseline(prev, base), 'utf8')
      phase2Baseline = base
      console.log(chalk.gray(`  ○ Baseline persistido — continúo a validación en este mismo run`))
    } else {
      console.log(chalk.gray(`  ○ Sin git para foto — valido por máquina + Jira directo`))
    }
  }
  if (fastPhases && phase2Baseline) {
    const curr = await fingerprint()
    const noMovement = curr === null || curr === phase2Baseline
    if (noMovement) {
      console.log(chalk.gray(`  ○ Sin cambios desde el baseline — valido por máquina + Jira (el fix puede ser anterior a la foto)`))
    }
    const m2 = await runMachineChecks()
    // Automático en fases: una sola lectura Jira (sin waits largos — el
    // runner los mataría). Sirve a ambas ramas: manual cierra con Done,
    // automático exige Pass para avanzar al reviewer.
    const [bugNow, tcNow] = await Promise.all([
      getTicket(bugKey).catch(() => null),
      getTicket(tcId).catch(() => null),
    ])
    const doneNow = PASS_STATUSES.includes(bugNow?.fields?.status?.name ?? '') ||
      PASS_STATUSES.includes(tcNow?.fields?.status?.name ?? '')
    const outcome = decidePhase2Outcome({
      machineRan: m2.ranAny, machineOk: m2.ok,
      isManual: !waitMode.wait, jiraDone: doneNow,
    })
    if (outcome === 'machine-rejected') {
      await finishManual(m2)
      return
    }
    if (!waitMode.wait) {
      await finishManual(m2, doneNow)
      return
    }
    if (outcome === 'auto-pending-pass') {
      console.log(chalk.cyan(`  Máquina al día — falta el Pass en Jira: marca ${tcId} → Pass (o cierra ${bugKey}) y re-corre: harness fail ${tcId}\n`))
      return
    }
    // Con Pass/Done en Jira: auto-avanzar si la máquina pasó (reviewer es opcional)
    if (doneNow && m2.ok) {
      const marked = await markTcValidated(tcId, `[harness:fail] Fix validado (máquina + Jira Done) — bug ${bugKey}`)
      console.log(chalk.green(`\n  ✓ Fix validado (máquina + Jira Done)${marked.status ? ` — ${tcId} → ${marked.status} en Jira` : ''} — corre: harness unblock ${parentId} → harness approve merge\n`))
      return
    }
    // Con Pass: si el reviewer ya aprobó, validado; si no, se stagea y se
    // sale (el veredicto llega en otro run — retener lo mataría el runner).
    const { reviewBugfixVerdict: verdictFn } = await import('../jira/bugs.js')
    const revRaw = await readFile(join(cwd, 'progress', parentId, 'review.json'), 'utf8').catch(() => null)
    const verdict = revRaw ? verdictFn(JSON.parse(revRaw.replace(/^\uFEFF/, ''))) : null
    if (verdict?.approved) {
      const marked = await markTcValidated(tcId, `[harness:fail] Fix validado (máquina + reviewer) — bug ${bugKey}`)
      console.log(chalk.green(`\n  ✓ Fix validado (máquina + reviewer)${marked.status ? ` — ${tcId} → ${marked.status} en Jira` : ''} — corre: harness unblock ${parentId} → harness approve merge\n`))
      return
    }
    console.log(chalk.cyan(`\n→ Pass en Jira detectado — falta veredicto del reviewer.`))
    console.log(chalk.cyan(`  Corre el reviewer sobre progress/${parentId}/fails/${tcId}.md y re-corre: harness fail ${tcId}\n`))
    return
  }

  // ── 7c. Esperar el fix (TTY o headless con worker: aquí SÍ hay quien
  // sostenga el proceso; el spawn ya se intentó arriba) ─────────────────────
  // AMBOS modos: nadie valida sobre nada — ni la máquina ni el humano.
  console.log(chalk.cyan(`\n→ Esperando el fix del programador en el repo...\n`))
  if (!await waitForRepoChange(await fingerprint())) return

  // ── 7d. Validación máquina inmediata sobre el fix ─────────────────────────
  const preMachine = await runMachineChecks()
  if (!waitMode.wait) {
    await finishManual(preMachine)
    return
  }
  if (waitMode.reason === 'unknown') {
    console.log(chalk.yellow(`  ⚠ Categoría del TC no determinada (sin labels ni match en matriz) — esperando como automático`))
  }
  console.log(chalk.cyan(`  Espero que ${tcId} vuelva a Pass en Jira (o se cierre ${bugKey}): funcionalidad verificada, no solo código cambiado.`))

  // Espera post-fix: bug Done o TC en Pass, con heartbeat; pregunta
  // seguir/salir por ciclo.
  const isDone = (name) => PASS_STATUSES.includes(name ?? '')
  let fixed = false
  for (;;) {
    const t0 = Date.now()
    let lastBeat = 0
    while (Date.now() - t0 < WAIT_MS) {
      const [bug, tc] = await Promise.all([
        getTicket(bugKey).catch(() => null),
        getTicket(tcId).catch(() => null),
      ])
      if (isDone(bug?.fields?.status?.name) || isDone(tc?.fields?.status?.name)) {
        fixed = true
        break
      }
      await sleep(60_000)
      const elapsed = Date.now() - t0
      if (elapsed - lastBeat >= 60_000) {
        lastBeat = elapsed
        console.log(chalk.gray(`  … ${Math.round(elapsed / 1000)}s esperando que ${tcId} vuelva a Pass (va en: ${tc?.fields?.status?.name ?? '?'})`))
      }
    }
    if (fixed) break
    if (!interactive) {
      console.log(chalk.yellow(`\n  ⏱ Sin evidencia de fix en 30 min — re-corre: harness fail ${tcId} (reutiliza el bug)\n`))
      return
    }
    const { again } = await inquirer.prompt([{
      type: 'confirm', name: 'again',
      message: '¿Seguir esperando evidencia del fix (bug Done o TC en Pass)?',
      default: true,
    }])
    if (!again) {
      console.log(chalk.cyan(`  Ejecuta el agente programador, re-ejecuta ${tcId} en Jira,`))
      console.log(chalk.cyan(`  luego: harness unblock ${parentId} → harness approve merge\n`))
      return
    }
  }

  // ── 8. Validación del fix con reviewer (loop hasta aprobado, máx 3) ────
  // El programador no cierra con "ya lo solucioné": el reviewer verifica el
  // fix contra la evidencia del Bug; su rechazo regresa al programador con
  // findings. Reutiliza review_<padre>.json para que Gate 3 vea el veredicto
  // fresco (una aprobación previa al bug queda invalidada con razón).
  const { reviewBugfixVerdict } = await import('../jira/bugs.js')
  // (simpleGit/fingerprint/fileSig/waitForRepoChange/runMachineChecks viven
  // arriba en 7b: los usan ambos modos + este loop)
  const reviewPath = join(cwd, 'progress', parentId, 'review.json')
  const stageReviewer = async (round, priorFindings = []) => {
    await writeCurrent(
      SESSION_BEHAVIOR +
      `# Current Task: Revisar fix de ${bugKey}\n\n` +
      `**Ticket:** ${parentId} (bug ${bugKey}, TC ${tcId} — ronda ${round})\n\n` +
      `Verifica que el fix corrige la evidencia de \`progress/${parentId}/fails/${tcId}.md\`.\n\n` +
      `## Input\n` +
      `- Read: \`progress/${parentId}/fails/${tcId}.md\` (evidencia del fallo)\n` +
      `- Read: \`progress/${parentId}/impl.json\` (archivos modificados por el fix)\n` +
      `- Jira: bug ${bugKey}\n` +
      (priorFindings.length
        ? `## Rechazo anterior (corregir sí o sí)\n` + priorFindings.map(f => `- ${formatFinding(f)}`).join('\n') + `\n\n`
        : ``) +
      `## Output\n` +
      `- Write to: \`progress/${parentId}/review.json\` con {approved: boolean, findings: []}\n` +
      `- approved: false si el fix no cubre la evidencia o viola arquitectura\n\n` +
      `Follow the reviewer role instructions in .harness/agents/prompts/reviewer.md\n`,
      cwd
    )
    await appendGraphifyContextToCurrent(parentId, cwd).catch(() => false)
    await appendHistory(`[harness fail] revisión del fix pedida (ronda ${round}) para ${bugKey}`, cwd)
    const { maybeSpawnAgent: spawnReviewer } = await import('../agents/runner.js')
    await spawnReviewer({ cwd, timeoutMs: WAIT_MS, role: 'reviewer', phase: 'review' })
  }
  const stageProgrammerRefix = async (findings) => {
    await writeCurrent(
      SESSION_BEHAVIOR +
      `# Current Task: Re-fix ${bugKey} (rechazado por reviewer)\n\n` +
      `**Ticket:** ${parentId}\n\n` +
      `El reviewer rechazó el fix. Corrige estos findings:\n` +
      findings.map(f => `- ${formatFinding(f)}`).join('\n') + `\n\n` +
      `## Output\n` +
      `- Código corregido\n` +
      `- Actualizar \`progress/${parentId}/impl.json\` (merge en \`files_modified\`: añade el fix + cualquier archivo bajo \`progress/${parentId}/\` que toques, sin borrar lo ya declarado)\n\n` +
      `Follow the programador role instructions in .harness/agents/prompts/programador.md\n`,
      cwd
    )
    await appendGraphifyContextToCurrent(parentId, cwd).catch(() => false)
    await appendHistory(`[harness fail] re-fix pedido para ${bugKey} (${findings.length} findings)`, cwd)
    const { maybeSpawnAgent: spawnRefix } = await import('../agents/runner.js')
    await spawnRefix({ cwd, timeoutMs: WAIT_MS, role: 'programador', phase: 'implementation' })
  }
  const waitForNewReview = async (base) => {
    const t0 = Date.now()
    let lastBeat = 0
    for (;;) {
      const sig = await fileSig(reviewPath)
      if (sig && sig !== base) {
        try {
          const verdict = reviewBugfixVerdict(JSON.parse((await readFile(reviewPath, 'utf8')).replace(/^\uFEFF/, '')))
          if (verdict) return verdict
        } catch { /* a medio escribir — seguir esperando */ }
      }
      if (Date.now() - t0 >= WAIT_MS) break
      await sleep(10_000)
      const elapsed = Date.now() - t0
      if (elapsed - lastBeat >= 60_000) {
        lastBeat = elapsed
        console.log(chalk.gray(`  … ${Math.round(elapsed / 1000)}s esperando veredicto del reviewer`))
      }
    }
    if (!interactive) {
      console.log(chalk.yellow(`\n  ⏱ Sin veredicto en 30 min — re-corre: harness fail ${tcId} (reutiliza el bug)\n`))
      return null
    }
    const { again } = await inquirer.prompt([{
      type: 'confirm', name: 'again',
      message: '¿Seguir esperando el veredicto del reviewer?',
      default: true,
    }])
    if (!again) return null
    return waitForNewReview(base)
  }
  const MAX_VALIDATION_ROUNDS = 3
  let validated = false
  let lastFindings = []
  for (let round = 1; round <= MAX_VALIDATION_ROUNDS; round++) {
    // 1) Máquina primero: barato y determinístico. Si falla, ni se molesta
    // al reviewer — directo al programador con la salida real.
    const machine = await runMachineChecks()
    let verdict
    if (machine.ranAny && !machine.ok) {
      console.log(chalk.red(`\n  ✗ Verificación máquina falló — regresa al programador\n`))
      await appendHistory(`[harness fail] máquina rechazó fix (ronda ${round}): ${machine.findings.join(' | ').slice(0, 300)}`, cwd)
      verdict = { approved: false, findings: machine.findings }
    } else {
      // 2) Reviewer como segunda capa (criterio sobre lo que la máquina no ve)
      await stageReviewer(round, round > 1 ? lastFindings : [])
      console.log(chalk.cyan(`\n→ Revisión del fix pedida (ronda ${round}/${MAX_VALIDATION_ROUNDS}) — esperando veredicto...\n`))
      const revBase = await fileSig(reviewPath)
      verdict = await waitForNewReview(revBase)
      if (!verdict) return // usuario salió o timeout no-TTY
      if (verdict.approved) {
        validated = true
        break
      }      console.log(chalk.red(`\n  ✗ Reviewer rechazó el fix (${verdict.findings.length} findings) — regresa al programador\n`))
      await appendHistory(`[harness fail] fix rechazado (ronda ${round}): ${verdict.findings.map(formatFinding).join(' | ').slice(0, 300)}`, cwd)
    }
    if (round === MAX_VALIDATION_ROUNDS) break
    lastFindings = verdict.findings
    await stageProgrammerRefix(verdict.findings)
    console.log(chalk.cyan(`\n→ Re-fix pedido al programador — esperando cambios...\n`))
    if (!await waitForRepoChange(await fingerprint())) return
  }

  if (!validated) {
    console.log(chalk.yellow(`\n  3 rondas sin aprobación — continúa manual: revisa findings, `))
    console.log(chalk.yellow(`  luego: harness unblock ${parentId} → harness approve merge\n`))
    return
  }

  const marked = await markTcValidated(tcId, `[harness:fail] Fix validado (máquina + reviewer) — bug ${bugKey}`)
  console.log(chalk.green(`\n  ✓ Fix validado (máquina + reviewer)${marked.status ? ` — ${tcId} → ${marked.status} en Jira` : ''} — corre: harness unblock ${parentId} → harness approve merge\n`))
}
