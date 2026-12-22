import { writeCurrent, readCurrent, appendHistory } from '../state/progress.js'
import { appendDefect } from '../state/defects.js'
import chalk from 'chalk'
import ora from 'ora'
import { explainWaitForAgent } from './agentWait.js'
import { classifyAuthFailure, describeAuthReason } from '../auth/tokenDiagnostics.js'

const MAX_RETRIES = 5
const POLL_INTERVAL = 8000 // 8 segundos entre checks

// ─── Tipos de resultado de test ───────────────────────────────────────────────

export const RETRY_RESULT = {
  PASSED:     'passed',
  FAILED:     'failed',
  MAX_REACHED: 'max_retries_reached',
  WAITING_FOR_AGENT: 'waiting_for_agent',
  INFRA_BLOCKED: 'infra_blocked',
  NOT_RUN: 'not_run',
  BUDGET_EXCEEDED: 'budget_exceeded',
  CHECK_DEFECT: 'check_defect',
}

// ─── Loop principal ───────────────────────────────────────────────────────────

/**
 * Ejecuta un runner de tests con retry automático.
 * Si falla, inyecta el stack trace en progress/current.md y espera
 * a que el agente corrija y vuelva a intentar.
 *
 * @param {Function} runTests - async fn() → { passed, failed, errors[], exitCode }
 * @param {string}   featureId
 * @param {string}   cwd
 * @returns {{ result, attempts, lastOutput }}
 */
export async function retryLoop(runTests, featureId, cwd = process.cwd(), {
  interactive = process.stdin.isTTY === true && process.env.HARNESS_NONINTERACTIVE !== '1',
  workerSpawned = false,
  gate = null,
} = {}) {
  let attempt = 0

  while (attempt < MAX_RETRIES) {
    attempt++
    const spinner = ora(`[${attempt}/${MAX_RETRIES}] Ejecutando tests...`).start()

    let output
    try {
      output = await runTests()
    } catch (err) {
      output = {
        passed: 0,
        failed: 1,
        errors: [err.message],
        exitCode: 1,
        failureKind: err?.kind ?? null,
        environmentBlocked: err?.kind === 'environment_blocked',
      }
    }

    const allPassed = output.exitCode === 0 && output.failed === 0 &&
      (output.notRun ?? []).length === 0

    if (allPassed) {
      spinner.succeed(`[${attempt}/${MAX_RETRIES}] Tests pasaron`)
      await appendHistory(`Retry loop: PASSED en intento ${attempt} para ${featureId}`, cwd)
      return { result: RETRY_RESULT.PASSED, attempts: attempt, lastOutput: output }
    }

    // Defecto de check (preflight, expected, cleanup): no se arregla con otro
    // agente de producto. Se detiene para que QA corrija el contrato.
    const hasCheckDefect = (output.checkDefects ?? 0) > 0 ||
      output.failureKind === 'check_defect' ||
      (output.failedTests ?? []).some(test => test.kind === 'check_defect')
    if (hasCheckDefect) {
      spinner.fail(`[${attempt}/${MAX_RETRIES}] defecto de check`)
      await injectCheckDefectNotice(featureId, attempt, output, cwd)
      await appendDefect(featureId, {
        kind: 'check_defect',
        gate,
        owner: 'qa',
        description: 'El contrato de un check es inválido o no se cumple con la salida sana',
        command: (output.issues ?? []).find(issue => issue.command)?.command ?? null,
        exit_code: null,
        evidence: (output.issues ?? []).map(issue =>
          `${issue.check ?? 'check'}: ${issue.error ?? 'error'}` +
          (issue.command ? ` — ${issue.command}` : '')
        ).slice(0, 20),
        next_action: 'Corregir progress/<ticket>/qa_matrix.json y re-aprobar la matriz',
      }, cwd).catch(() => {})
      await appendHistory(
        `Retry loop: CHECK_DEFECT en intento ${attempt} para ${featureId}`,
        cwd
      )
      console.log(chalk.yellow(
        '\n  ⏸ Defecto del contrato del check (preflight/expected/cleanup). ' +
        'No se lanza un agente de producto; corrige la QA matrix y re-corre.\n'
      ))
      return { result: RETRY_RESULT.CHECK_DEFECT, attempts: attempt, lastOutput: output }
    }

    // Presupuesto agotado: no es un fallo del producto ni una precondición.
    // El gate se detiene con estado explícito para que el humano suba el
    // presupuesto, acote el alcance o declare timeouts reales.
    const budgetBlocked = (output.notRun ?? []).filter(item => item.kind === 'budget_exceeded')
    if (budgetBlocked.length > 0) {
      spinner.warn(`[${attempt}/${MAX_RETRIES}] ${budgetBlocked.length} check(s) sin presupuesto`)
      await appendDefect(featureId, {
        kind: 'budget_exceeded',
        gate,
        owner: 'human',
        description: 'El presupuesto de ejecución se agotó antes de correr el check',
        command: budgetBlocked[0]?.command ?? null,
        evidence: budgetBlocked.map(item => `${item.name}: ${item.reason ?? 'sin motivo'}`).slice(0, 20),
        next_action: 'Subir qa.execution.gate_budget_ms/block_budget_ms, acotar el alcance o declarar timeout_ms',
      }, cwd).catch(() => {})
      await appendHistory(
        `Retry loop: BUDGET_EXCEEDED (${budgetBlocked.length}) en intento ${attempt} para ${featureId}`,
        cwd
      )
      console.log(chalk.yellow(
        `\n  ⏸ ${budgetBlocked.length} check(s) no ejecutados por presupuesto. ` +
        'No es un fallo del producto; ajusta el presupuesto o el alcance.\n'
      ))
      return { result: RETRY_RESULT.BUDGET_EXCEEDED, attempts: attempt, lastOutput: output }
    }

    const notRunCount = (output.notRun ?? []).length
    if (notRunCount > 0 && (output.failed ?? 0) === 0) {
      spinner.warn(`[${attempt}/${MAX_RETRIES}] ${notRunCount} check(s) no ejecutados por precondición`)
    } else {
      spinner.fail(`[${attempt}/${MAX_RETRIES}] ${output.failed ?? '?'} test(s) fallaron`)
    }

    // Un check que no pudo ejecutar por precondición no es un fallo del
    // producto: no se lanza agente, pero el gate tampoco se pone verde.
    if ((output.notRun ?? []).length > 0) {
      await injectNotRunNotice(featureId, attempt, output, cwd)
      await appendDefect(featureId, {
        kind: 'not_run',
        gate,
        owner: 'human',
        description: 'Check no ejecutado por precondición de estado',
        command: output.notRun[0]?.command ?? null,
        evidence: output.notRun.map(item => `${item.name}: ${item.reason ?? 'sin motivo'}`).slice(0, 20),
        next_action: 'Revisar el estado del entorno o aceptar la excepción con --accept-not-run',
      }, cwd).catch(() => {})
      await appendHistory(
        `Retry loop: NOT_RUN (${output.notRun.length}) en intento ${attempt} para ${featureId}`,
        cwd
      )
      console.log(chalk.yellow(
        `\n  ⏸ ${output.notRun.length} check(s) no ejecutados por precondición. ` +
        `No es un fallo del producto; requiere decisión humana.\n`
      ))
      return { result: RETRY_RESULT.NOT_RUN, attempts: attempt, lastOutput: output }
    }

    // Un fallo de entorno o de herramienta no se arregla con otro agente.
    const infraKind = output.failureKind
    if (output.environmentBlocked === true ||
      ['environment_blocked', 'auth_failed', 'tool_queue_timeout', 'tool_stalled'].includes(infraKind)) {
      const isAuth = infraKind === 'auth_failed'
      const authFailure = isAuth
        ? classifyAuthFailure((output.errors ?? []).join('\n'))
        : null
      const authHint = isAuth ? describeAuthReason(authFailure?.reason ?? 'invalid') : null
      await injectInfraNotice(featureId, attempt, infraKind ?? 'environment_blocked', output, cwd, {
        hint: authHint,
      })
      await appendDefect(featureId, {
        kind: 'environment_blocked',
        gate,
        owner: 'human',
        description: isAuth
          ? `Bloqueo de autenticación: ${authHint}`
          : `Bloqueo de entorno/herramienta: ${infraKind ?? 'environment_blocked'}`,
        evidence: (output.errors ?? []).slice(0, 10),
        next_action: isAuth ? authHint : 'Revisar contenedor/DB/token/servicio y re-correr',
      }, cwd).catch(() => {})
      await appendHistory(
        `Retry loop: INFRA_BLOCKED (${infraKind ?? 'environment_blocked'}) en intento ${attempt} para ${featureId}`,
        cwd
      )
      console.log(chalk.yellow(
        `\n  ⚠ ${isAuth ? 'Bloqueo de autenticación' : 'Bloqueo de entorno/herramienta'} ` +
        `(${infraKind ?? 'environment_blocked'}). No se lanza un agente de corrección.\n` +
        (isAuth
          ? `  ${authHint}.\n`
          : '  Revisa Chroma/Ollama, contenedor, DB, token o el timeout; luego re-corre.\n')
      ))
      return { result: RETRY_RESULT.INFRA_BLOCKED, attempts: attempt, lastOutput: output }
    }

    // Sin TTY ni worker no hay nadie que corrija mientras el comando espera.
    // Se escribe el handoff y se sale: el agente/humano re-corre el comando.
    if (!interactive && !workerSpawned) {
      await injectStackTrace(featureId, attempt, output, cwd)
      await appendDefect(featureId, {
        kind: 'product_failed',
        gate,
        owner: 'implementer',
        description: 'La verificación falló y requiere corrección de implementación',
        command: output.failedTests?.[0]?.name ?? null,
        evidence: (output.errors ?? []).slice(0, 10),
        next_action: 'Corregir la causa y re-correr el gate',
      }, cwd).catch(() => {})
      const explanation = explainWaitForAgent({
        interactive,
        workerSpawned,
        isTTY: process.stdin.isTTY === true,
        nonInteractive: process.env.HARNESS_NONINTERACTIVE === '1',
      })
      await appendHistory(
        `Retry loop: WAITING_FOR_AGENT en intento ${attempt} para ${featureId} ` +
        `(${explanation.reason})`,
        cwd
      )
      console.log(chalk.yellow(`\n  ⏸ ${explanation.message}`))
      for (const action of explanation.actions) console.log(chalk.gray(`  · ${action}`))
      console.log()
      return { result: RETRY_RESULT.WAITING_FOR_AGENT, attempts: attempt, lastOutput: output }
    }

    if (attempt >= MAX_RETRIES) {
      console.log(chalk.red(`\n✗ Límite de ${MAX_RETRIES} intentos alcanzado. Intervención humana requerida.\n`))
      await appendHistory(`Retry loop: MAX_RETRIES alcanzado (${MAX_RETRIES}) para ${featureId}`, cwd)

      // R10.4 — pasos 2-5: operaciones Jira cuando se alcanza el límite
      try {
        const { loadConfig }    = await import('../config/loader.js')
        const { initJiraClient, createIssue, addComment, addIssueLink } = await import('../jira/client.js')
        const { blockTicket }   = await import('../jira/labels.js')
        const { harness, mcp }  = await loadConfig(cwd)
        initJiraClient(mcp)

        const errSummary = (output.errors ?? []).slice(0, 3).join(' | ')
        const stackTrace = [
          ...(output.errors ?? []),
          output.stderr ?? '',
        ].filter(Boolean).join('\n').slice(0, 2000)

        // R10.4.2 — añadir harness:blocked en Jira
        await blockTicket(featureId, `Max retries (${MAX_RETRIES}) alcanzado`)

        // R10.4.4 — crear Bug ticket con stack trace completo
        const projectKey = featureId.split('-')[0]
        let bugId = null
        try {
          const bug = await createIssue({
            project:     { key: projectKey },
            issuetype:   { name: 'Bug' },
            summary:     `[harness:blocked] ${featureId} — ${errSummary.slice(0, 80)}`,
            description: {
              type: 'doc', version: 1,
              content: [
                { type: 'paragraph', content: [{ type: 'text', text: `Pasos para reproducir:\nEjecutar harness approve tests — el agente falló ${MAX_RETRIES} veces consecutivas.` }] },
                { type: 'paragraph', content: [{ type: 'text', text: `Comportamiento esperado:\nTests deben pasar sin intervención manual.` }] },
                { type: 'paragraph', content: [{ type: 'text', text: `Comportamiento actual:\n${errSummary}` }] },
                { type: 'paragraph', content: [{ type: 'text', text: `Entorno:\nSee progress/current.md for full stack trace.` }] },
              ],
            },
            labels: ['harness:ready', 'harness:dev'],
          })
          bugId = bug.key
          // Trazabilidad Bug → Story (best-effort, mismo nivel que la creación)
          await addIssueLink(bugId, featureId, 'relates to')
        } catch { /* best-effort bug creation */ }

        // R10.4.3 — comentario en Jira con referencia al bug
        const comment = [
          `[harness:blocked] Retry loop alcanzó el límite de ${MAX_RETRIES} intentos.`,
          bugId ? `Bug creado: ${bugId}` : '',
          `Stack trace en: progress/current.md`,
          stackTrace ? `\n\`\`\`\n${stackTrace}\n\`\`\`` : '',
        ].filter(Boolean).join('\n')
        await addComment(featureId, comment)

        // R10.4.5 — notificar al usuario
        if (bugId) {
          console.log(chalk.red(`  Bug creado en Jira: ${bugId}`))
        }
        console.log(chalk.yellow(`  Label harness:blocked añadido a ${featureId} en Jira`))
        console.log(chalk.gray('  Comentario con stack trace añadido al ticket\n'))
      } catch (jiraErr) {
        console.log(chalk.yellow(`  ⚠ No se pudo completar la operación Jira: ${jiraErr.message}`))
      }

      return { result: RETRY_RESULT.MAX_REACHED, attempts: attempt, lastOutput: output }
    }

    // Inyectar stack trace en current.md para que el agente lo vea
    await injectStackTrace(featureId, attempt, output, cwd)
    await appendDefect(featureId, {
      kind: 'product_failed',
      gate,
      owner: 'implementer',
      description: 'La verificación falló y requiere corrección de implementación',
      command: output.failedTests?.[0]?.name ?? null,
      evidence: (output.errors ?? []).slice(0, 10),
      next_action: 'Corregir la causa y re-correr el gate',
    }, cwd).catch(() => {})

    // Esperar a que el agente corrija
    await waitForAgentFix(featureId, attempt, cwd)
  }

  return { result: RETRY_RESULT.MAX_REACHED, attempts: attempt, lastOutput: null }
}

// ─── Inyectar stack trace ─────────────────────────────────────────────────────

async function injectNotRunNotice(featureId, attempt, output, cwd) {
  const current = await readCurrent(cwd) ?? ''
  const clean = current.replace(/\n---\n\n## \[HARNESS (RETRY|INFRA|NOT_RUN)[\s\S]*$/m, '')
  const lines = (output.notRun ?? [])
    .map(item => `- ${item.name}: ${item.reason}${item.command ? ` (\`${item.command}\`)` : ''}`)
    .join('\n')
  const notice = `

---

## [HARNESS NOT_RUN ${attempt}/${MAX_RETRIES}]

Hay checks que **no se ejecutaron** por una precondición de estado.
No es un fallo del producto y el CLI **no lanza un agente de corrección**.

${lines || '- sin detalle'}

### Acción
1. Revisa el estado del entorno (instalación, migración, seed, lock, despliegue).
2. Decide si la precondición ya está satisfecha o si hay que restaurar el estado.
3. Si aceptas la excepción, re-corre con \`--accept-not-run\` y deja el motivo.
`
  await writeCurrent(clean + notice, cwd)
  console.log(chalk.yellow('\n  Aviso de not_run inyectado en progress/current.md'))
}

async function injectCheckDefectNotice(featureId, attempt, output, cwd) {
  const current = await readCurrent(cwd) ?? ''
  const clean = current.replace(/\n---\n\n## \[HARNESS (RETRY|INFRA|NOT_RUN|CHECK_DEFECT)[\s\S]*$/m, '')
  const issues = output.issues ?? []
  const lines = issues.map(issue => {
    const where = issue.file
      ? `${issue.file}${issue.line ? `:${issue.line}` : ''}${issue.column ? `:${issue.column}` : ''}`
      : (issue.line ? `línea ${issue.line}` : '')
    return `- ${issue.check ?? 'check'}: ${issue.error ?? 'error'}${where ? ` [${where}]` : ''}` +
      (issue.command ? ` — \`${issue.command}\`` : '')
  }).join('\n')
  const notice = `

---

## [HARNESS CHECK_DEFECT ${attempt}/${MAX_RETRIES}]

El contrato de uno o más checks es inválido o no se cumple con la salida sana.
No es un fallo del producto y el CLI **no lanza un agente de corrección**.
Dueño del defecto: **qa**.

${lines || '- sin detalle'}

### Acción
1. Corrige el check o su \`expected\`/\`cleanup\` en \`progress/${featureId}/qa_matrix.json\`.
2. Re-aprueba la matriz si cambió.
3. Re-corre \`harness approve tests ${featureId}\`.
`
  await writeCurrent(clean + notice, cwd)
  console.log(chalk.yellow('\n  Defecto de check inyectado en progress/current.md'))
}

async function injectInfraNotice(featureId, attempt, kind, output, cwd, { hint = null } = {}) {
  const current = await readCurrent(cwd) ?? ''
  const clean = current.replace(/\n---\n\n## \[HARNESS (RETRY|INFRA)[\s\S]*$/m, '')
  const errors = [...(output.errors ?? []), output.stderr ?? ''].filter(Boolean).join('\n')
  const isAuth = kind === 'auth_failed'
  const notice = `

---

## [HARNESS INFRA ${attempt}/${MAX_RETRIES}]

No es un fallo de código: el bloqueo es de ${isAuth ? 'autenticación' : 'entorno o herramienta'} (\`${kind}\`).
El CLI **no lanza un agente de corrección**.

### Detalle
\`\`\`
${errors.slice(0, 2000) || 'sin detalle'}
\`\`\`

### Acción
${isAuth && hint
  ? `1. ${hint}.\n2. Re-corre el comando.`
  : '1. Revisa contenedor/DB/token/API o el servicio de embeddings.\n2. Corrige el entorno.\n3. Re-corre el comando.'}
`
  await writeCurrent(clean + notice, cwd)
  console.log(chalk.yellow('\n  Aviso de infraestructura inyectado en progress/current.md'))
}

async function injectStackTrace(featureId, attempt, output, cwd) {
  // R14.2 — si el agente consumió el roast del ciclo anterior, archivarlo
  const { archiveRoast } = await import('../state/progress.js')
  await archiveRoast(featureId, cwd).catch(() => {}) // best-effort
  const errors  = output.errors ?? []
  const stderr  = output.stderr ?? ''
  const combined = [...errors, stderr].filter(Boolean).join('\n')

  const failed = output.failedTests ?? []
  const commandFailures = failed.filter(t => t.kind === 'test_command')
  const testFailures = failed.filter(t => t.kind !== 'test_command')
  const commandBlock = commandFailures.length > 0
    ? `\n### Fallo del comando de verificación\n${commandFailures.map(t => `- ${t.name}: ${t.error ?? t.status}`).join('\n')}\n`
    : ''
  const testBlock = testFailures.length > 0
    ? testFailures.map(t => `- ${t.name}: ${t.error ?? t.status}`).join('\n')
    : '- Sin tests del ticket marcados como fallidos (ver comando/stack trace)'

  const injection = `

---

## [HARNESS RETRY ${attempt}/${MAX_RETRIES}]

La verificación falló. Corrige la causa y guarda los archivos.
El CLI volverá a ejecutar la verificación automáticamente.

### Stack trace / Errores
\`\`\`
${combined.slice(0, 3000)}${combined.length > 3000 ? '\n...(truncado)' : ''}
\`\`\`
${commandBlock}
### Tests del ticket fallidos
${testBlock}

### Acción requerida
1. Lee el stack trace
2. Corrige la causa
3. El CLI detectará los cambios automáticamente
`

  const current = await readCurrent(cwd) ?? ''
  // Eliminar injection anterior si existe
  const clean = current.replace(/\n---\n\n## \[HARNESS RETRY[\s\S]*$/m, '')
  await writeCurrent(clean + injection, cwd)

  console.log(chalk.yellow(`\n  Stack trace inyectado en progress/current.md`))
  console.log(chalk.gray(`  El agente debe leer current.md y corregir el código\n`))
}

// ─── Esperar fix del agente ───────────────────────────────────────────────────

async function waitForAgentFix(featureId, attempt, cwd) {
  const simpleGit = await import('simple-git').then(m => m.default)
  const git = simpleGit(cwd)

  console.log(chalk.cyan(`  Esperando que el agente corrija los tests...`))
  console.log(chalk.gray(`  (El CLI detecta cambios en el repo automáticamente)\n`))

  // Capturar estado actual del repo (TODO el estado, no solo modified:
  // con árbol sucio el `|| modified.length > 0` retornaba al instante sin
  // esperar al agente, quemando los 5 intentos en segundos).
  const fingerprint = (st) => st
    ? [...(st.modified ?? []), ...(st.created ?? []), ...(st.deleted ?? []),
       ...(st.renamed ?? []).map(r => `${r.from}→${r.to}`),
       ...(st.not_added ?? [])].sort().join('|')
    : ''
  const hashBefore = fingerprint(await git.status().catch(() => null))

  const MAX_WAIT  = 30 * 60 * 1000 // 30 minutos
  const start     = Date.now()

  while (Date.now() - start < MAX_WAIT) {
    await new Promise(r => setTimeout(r, POLL_INTERVAL))

    const hashNow = fingerprint(await git.status().catch(() => null))

    // Solo continuar cuando el estado CAMBIE respecto al inicio de la espera
    if (hashNow !== hashBefore) {
      // Esperar un momento más para que el agente termine de guardar
      await new Promise(r => setTimeout(r, 3000))
      console.log(chalk.green('  ✓ Cambios detectados — ejecutando tests de nuevo...\n'))
      return
    }
  }

  console.log(chalk.yellow('  Timeout esperando cambios. Re-ejecutando tests de todos modos...\n'))
}
