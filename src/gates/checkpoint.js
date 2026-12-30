import fsExtra from 'fs-extra'
const { pathExists, readFile } = fsExtra
import { join, relative } from 'path'
import chalk from 'chalk'
import { AGENT_OUTPUT_SCHEMAS, ImplOutputSchema } from '../config/schema.js'
import { readOutput, syncImplFilesModified, getOutputPath } from '../state/progress.js'
import { getByJiraId } from '../state/featureList.js'
import { validateAllTestCasesPassed, displayBlockedMerge, getLinkedTestCases, PASS_STATUSES, normalizeTCName } from '../jira/testCases.js'
import { reconcileTestCases, readMatrixApproval, resolveMatrixApproval } from '../jira/reconcile.js'
import { matrixDelta, formatMatrixDelta, approvalIntegrityIssues } from '../qa/matrixDelta.js'
import { validateSpecs, validateQaMatrix, validateArchitectureDoc } from '../qa/artifactValidator.js'
import { checkPlaywrightSuite } from '../qa/playwrightSuite.js'
import { loadProjectBoundary, gitIgnoredPaths, filterDeclaredPaths } from '../project/scope.js'
import { blockingFindings, riskFindings, formatFinding, normalizeFindings, reviewScopeIssues, limitations } from '../qa/reviewFindings.js'
import { changedPathsForTicket } from '../git/changedFiles.js'
import { ensureTicketState, recordGateApproval, recordGateFailure, readTicketState } from '../state/ticketState.js'
import { appendDefect, readDefects, openDefects } from '../state/defects.js'
import { gateEvidenceIssues } from '../qa/gateEvidence.js'

// ─── Gate 1: Docs ─────────────────────────────────────────────────────────────

export async function checkDocsGate(featureId, cwd = process.cwd()) {
  const specsDir = join(cwd, 'progress', featureId, 'specs')
  const required = ['requirements.md', 'design.md', 'tasks.md']
  const missing = []

  for (const file of required) {
    if (!await pathExists(join(specsDir, file))) {
      missing.push(`progress/${featureId}/specs/${file}`)
    }
  }

  if (missing.length > 0) {
    return {
      passed: false,
      errors: [`Missing spec files:\n${missing.map(f => `  - ${f}`).join('\n')}`],
    }
  }

  const [requirements, design, tasks] = await Promise.all(
    required.map(file => readFile(join(specsDir, file), 'utf8'))
  )
  const feature = await getByJiraId(featureId, cwd).catch(() => null)
  const discovery = await readFile(join(cwd, 'progress', featureId, 'discovery.json'), 'utf8')
    .then(text => JSON.parse(text.replace(/^\uFEFF/, '')))
    .catch(() => null)
  const ticketStateForSpecs = await readTicketState(featureId, cwd).catch(() => null)
  const readOnly = discovery?.read_only === true || ticketStateForSpecs?.discovery?.read_only === true
  const boundary = await loadProjectBoundary(cwd)
  const errors = validateSpecs({
    requirements,
    design,
    tasks,
    enforceMeasurable: feature?.status !== 'done',
    cwd,
    readOnly,
    boundary,
    ticketId: featureId,
  })
  if (Array.isArray(discovery?.reuse) && discovery.reuse.length > 0 && !/^##\s+Reuse plan\b/im.test(design)) {
    errors.push('design.md: falta "## Reuse plan" porque discovery declara decisiones de reutilización/refactor.')
  }
  // G01: si el contexto Graphify quedó parcial, el discovery debe declararlo
  // (context.status + context.missing). Escape explícito: BEST_EFFORT.
  if (process.env.HARNESS_GRAPHIFY_BEST_EFFORT !== '1') {
    const graphifyStatus = await readFile(join(cwd, 'progress', featureId, 'graphify_context.status.json'), 'utf8')
      .then(text => JSON.parse(text.replace(/^\uFEFF/, '')))
      .catch(() => null)
    const missing = Array.isArray(graphifyStatus?.missing_levels) ? graphifyStatus.missing_levels : []
    const degraded = ['partial', 'degraded', 'unavailable'].includes(graphifyStatus?.status)
    if (degraded && missing.length > 0) {
      const ctx = discovery?.context ?? null
      const declared = Boolean(ctx && ctx.status && ctx.status !== 'not_verified' &&
        Array.isArray(ctx.missing) && ctx.missing.length > 0)
      if (!declared) {
        errors.push(
          `contexto Graphify parcial (niveles faltantes: ${missing.join(', ')}): ` +
          'el discovery debe declarar context.status y context.missing.'
        )
      }
    }
  }
  const architecture = await readFile(join(cwd, 'docs', 'architecture.md'), 'utf8').catch(() => null)
  if (architecture !== null) {
    errors.push(...validateArchitectureDoc(architecture))
  }
  if (errors.length > 0) {
    return { passed: false, errors }
  }

  return { passed: true, errors: [] }
}

// ─── Gate 2: Tests ────────────────────────────────────────────────────────────

// P-5: aviso no bloqueante cuando el ticket toca un sistema con MCP
// configurado y el impl no registra evidencia MCP ni un fallback en `notes`.
export function mcpEvidenceWarnings({ impl = {}, discovery = null, config = {}, ticketText = '' } = {}) {
  const servers = Object.keys(config?.mcp?.servers ?? {}).map(name => String(name).trim()).filter(Boolean)
  if (servers.length === 0) return []
  const evidence = Array.isArray(impl?.mcp_evidence) ? impl.mcp_evidence : []
  if (evidence.length > 0) return []
  const notes = String(impl?.notes ?? '').trim()
  if (notes) return []
  const haystack = `${ticketText ?? ''}\n${JSON.stringify(discovery ?? {})}`.toLowerCase()
  const touched = servers.filter(server => haystack.includes(server.toLowerCase()))
  if (touched.length === 0) return []
  return [
    `MCP configurado (${touched.join(', ')}) y el ticket/discovery toca ese sistema, pero ` +
    'impl.json no declara `mcp_evidence[]` ni `no_mcp_reason` en `notes`. ' +
    'Registrá `{ server, tool, summary, result_hash }` de la verificación read-only o el motivo/fallback en `notes` (P-5).',
  ]
}

// D3: en modo post-impl `tests_run` se deriva 1:1 de la matriz + evidencia de
// QA, en lugar de exigirla al programador. `evidence` = check_evidence de QA.
export function deriveTestsRunFromEvidence(qaMatrix = {}, evidence = {}) {
  const automated = Array.isArray(qaMatrix?.automated_tests) ? qaMatrix.automated_tests : []
  return automated.map(test => {
    const name = String(test?.name ?? '').trim()
    const ev = evidence?.[name]
    const status = ev?.status === 'passed'
      ? 'passed'
      : ev?.status === 'failed'
        ? 'failed'
        : 'not_run'
    const entry = {
      name,
      status,
      jira_test_case_id: test?.jira_test_case_id ?? test?.tc_id ?? null,
    }
    if (ev?.reason) entry.reason = String(ev.reason)
    return entry
  })
}

// Puro: tests automatizados de la matriz que el programador no declaró en
// impl.tests_run. Manuales no se exigen aquí (se validan en Jira).
export function missingAutomatedDeclarations(qaMatrix = {}, impl = {}) {
  const automated = qaMatrix?.automated_tests ?? []
  const runs = impl?.tests_run ?? []
  const haveNames = new Set(runs.map(r => normalizeTCName(r?.name)).filter(Boolean))
  const haveIds = new Set(runs.map(r => normalizeTCName(r?.jira_test_case_id)).filter(Boolean))
  return automated.filter(test => {
    const name = normalizeTCName(test?.name)
    const id = normalizeTCName(test?.jira_test_case_id)
    return !(name && haveNames.has(name)) && !(id && haveIds.has(id))
  }).map(test => test?.name).filter(Boolean)
}

export async function checkTestsGate(featureId, cwd = process.cwd(), options = {}) {
  await ensureTicketState(featureId, { cwd }).catch(() => {})
  const qaJsonPath = join(cwd, 'progress', featureId, 'qa_matrix.json')

  if (!await pathExists(qaJsonPath)) {
    return {
      passed: false,
      errors: [
        `QA matrix not found. Run: harness approve docs first.\n` +
        `  Expected: progress/${featureId}/qa_matrix.json`
      ],
    }
  }

  // La fuente de verdad es el JSON. El .md es el artefacto humano: puede
  // estar en español, inglés o no tener encabezados; no decide el gate.
  let qaJson
  try {
    qaJson = JSON.parse((await readFile(qaJsonPath, 'utf8')).replace(/^\uFEFF/, ''))
  } catch (err) {
    return {
      passed: false,
      errors: [`progress/${featureId}/qa_matrix.json ilegible: ${err.message}`],
    }
  }

  const automated = Array.isArray(qaJson?.automated_tests) ? qaJson.automated_tests : []
  const manual = Array.isArray(qaJson?.manual_tests) ? qaJson.manual_tests : []
  const warnings = []

  const requirements = await readFile(
    join(cwd, 'progress', featureId, 'specs', 'requirements.md'),
    'utf8'
  ).catch(() => '')
  const matrixErrors = validateQaMatrix(qaJson, {
    requirements,
    contractMode: options.contractMode ?? 'legacy',
    execution: options.execution ?? null,
    postImplMatrix: options.postImplMatrix === true,
  })
  if (matrixErrors.length > 0) {
    return { passed: false, errors: matrixErrors }
  }
  const playwrightSuite = await checkPlaywrightSuite(featureId, qaJson, cwd)
  if (playwrightSuite.errors.length > 0) {
    return { passed: false, errors: playwrightSuite.errors }
  }
  if (playwrightSuite.required && playwrightSuite.hash) {
    const approval = await readMatrixApproval(featureId, cwd)
    if (!approval || approval.playwright_hash !== playwrightSuite.hash) {
      return {
        passed: false,
        errors: [
          'La suite Playwright cambió después de la aprobación. ' +
          'Re-aprueba con el menú de OpenCode y la opción existente: ' +
          `harness approve tests ${featureId} --approve-matrix.`,
        ],
      }
    }
  }

  // Matriz vacía (ticket no-código: documentación o similar): no se exige
  // ningún test, pero solo se continúa con exención humana explícita +
  // motivo en el historial. Sin humano (--no-wait) no hay exención posible.
  const emptyMatrix = (automated.length + manual.length) === 0

  // Validar output del programador: debe existir Y tener files_modified no vacío
  const implPath = join(cwd, 'progress', featureId, 'impl.json')
  if (!await pathExists(implPath)) {
    return {
      passed: false,
      errors: [`Implementation output not found: progress/${featureId}/impl.json`],
    }
  }

  // Auto-sync: la carpeta del ticket es parte de lo trabajado. Si el
  // programador/implementer solo declaró código, se fusionan los artefactos
  // del ticket (specs, discovery, qa_matrix, playwright, context, arch_diff...)
  // en files_modified antes de validar. Solo añade, nunca borra.
  try { await syncImplFilesModified(featureId, cwd) } catch { /* best-effort */ }

  const implOutput = await readOutput('programador', featureId, cwd)
  const implValidation = ImplOutputSchema.safeParse(implOutput)
  if (!implValidation.success) {
    const issues = implValidation.error.issues.map(i => `  ${i.path.join('.')}: ${i.message}`)
    return {
      passed: false,
      errors: [`Invalid progress/${featureId}/impl.json:\n${issues.join('\n')}`],
    }
  }
  if (!implValidation.data.files_modified?.length) {
    return {
      passed: false,
      errors: [`progress/${featureId}/impl.json: files_modified is empty — programador must declare modified files`],
    }
  }
  // `impl.gates[]` es evidencia de comandos, no de TCs. Sin run_id/estado
  // terminal no certifica; un gate declarado en rojo bloquea Gate 2.
  const gateIssues = gateEvidenceIssues(implValidation.data.gates, { cwd })
  if (gateIssues.length > 0) {
    return {
      passed: false,
      errors: [
        'Gates declarados sin evidencia terminal:',
        ...gateIssues.map(issue => `  - ${issue}`),
        'Corre cada comando, registra name/command/status/run_id/evidence en impl.gates[] ' +
        'y separa los TCs en impl.tests_run[].',
      ],
    }
  }

  // B-08: si discovery declara comando de build/typecheck/compile, Gate 2 exige
  // al menos un gate verde que corresponda a ese comando del proyecto.
  {
    const discovery = await readFile(join(cwd, 'progress', featureId, 'discovery.json'), 'utf8')
      .then(raw => JSON.parse(raw.replace(/^\uFEFF/, '')))
      .catch(() => null)
    const cmds = [
      discovery?.environment?.commands?.build,
      discovery?.environment?.commands?.typecheck,
      discovery?.environment?.commands?.compile,
    ].map(v => String(v ?? '').trim()).filter(Boolean)
    if (cmds.length > 0) {
      const norm = (v) => String(v ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
      const gates = implValidation.data.gates ?? []
      const matched = gates.some(gate => {
        if (String(gate?.status ?? '') !== 'passed') return false
        const gcmd = norm(gate.command)
        const gname = norm(gate.name)
        return cmds.some(cmd => {
          const nc = norm(cmd)
          return gcmd.includes(nc) || nc.includes(gcmd) || gname === nc ||
            /build|typecheck|compile|type-check/.test(gname)
        })
      })
      if (!matched) {
        return {
          passed: false,
          errors: [
            `El ticket cambia código y discovery declara comando de verificación (${cmds.join('; ')}): ` +
            'impl.gates[] debe incluir al menos un gate de build/typecheck/compile en estado passed con run_id y evidence.',
            'Ejecutá el comando del proyecto y registralo en impl.gates[]; no asumas símbolos/tipos sin verificarlos.',
          ],
        }
      }
    }
  }

  const postImplMatrix = options.postImplMatrix === true
  let derivedTestsRun = null
  if (postImplMatrix) {
    const legacyRuns = Array.isArray(implValidation.data.tests_run) ? implValidation.data.tests_run : []
    if (legacyRuns.length > 0) {
      warnings.push(
        'impl.tests_run legacy presente: se acepta con warning; Gate 2 deriva tests_run 1:1 de la evidencia de QA (D3).'
      )
    }
    derivedTestsRun = deriveTestsRunFromEvidence(qaJson, options.qaEvidence ?? {})
  } else {
    const missingDeclared = missingAutomatedDeclarations(qaJson, implValidation.data)
    if (missingDeclared.length > 0) {
      return {
        passed: false,
        errors: [
          `progress/${featureId}/impl.json no declara todos los tests automatizados de la matriz: ${missingDeclared.join(', ')}.`,
          'Reconcilia la matriz completa en impl.tests_run antes de Gate 2 (no solo los tests que fallaron).',
        ],
      }
    }
  }

  // El scope del merge sale de files_modified: lo declarado debe existir en
  // disco o haber sido borrado/renombrado POR ESTE ticket. Un programador que
  // olvida declarar (o inventa paths) rompería el squash silenciosamente.
  {
    const changed = await changedPathsForTicket(cwd, options.baseBranch ?? null).catch(() => null)
    const missing = []
    for (const f of implValidation.data.files_modified) {
      if (await pathExists(join(cwd, f))) continue
      const touched = changed?.paths?.has(f) || changed?.deleted?.has(f) || changed?.renamed?.has(f)
      if (touched) continue
      missing.push(f)
    }
    if (missing.length > 0) {
      return {
        passed: false,
        errors: [`progress/${featureId}/impl.json declares files that do not exist:\n${missing.map(f => `  - ${f}`).join('\n')}\n` +
          `Declara solo archivos reales (migraciones y DDL incluidos), o archivos que este ticket borró/renombró.`],
      }
    }
  }

  // Frontera source/no-source: un archivo declarado como impacto debe poder
  // commitearse. node_modules, tooling generado, dependencias y estado local
  // se rechazan aquí — no en el merge, no con un warning.
  {
    const declared = implValidation.data.files_modified
    const boundary = await loadProjectBoundary(cwd)
    const ignored = await gitIgnoredPaths(cwd, declared)
    const { rejected } = filterDeclaredPaths(declared, { ticketId: featureId, boundary, ignored })
    if (rejected.length > 0) {
      return {
        passed: false,
        errors: [
          `progress/${featureId}/impl.json declara archivos fuera del scope commiteable:`,
          ...rejected.map(r => `  - ${r.path}: ${r.reason}`),
          `Corrige files_modified (solo source_paths, excepciones o progress/${featureId}/) ` +
          `o declara el root en harness.config.json → project.source_paths con harness setup.`,
        ],
      }
    }
  }

  // R18.13 — los artefactos reutilizables viven en progress/<ticket>/core/.
  // No se emite en cada ticket: solo si el rol creó un .core.md fuera del
  // árbol canónico. Decisiones, componentes, patrones, lecciones y guías usan
  // la misma ruta; la categoría vive dentro del artefacto.
  const coreRoot = join(cwd, 'progress', featureId, 'core')
  const misplacedCore = []
  const walkCore = async (dir) => {
    let entries = []
    try { entries = await fsExtra.readdir(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        await walkCore(full)
      } else if (entry.name.toLowerCase().endsWith('.core.md')) {
        const rel = full.replace(/\\/g, '/')
        if (!rel.startsWith(coreRoot.replace(/\\/g, '/') + '/')) misplacedCore.push(rel)
      }
    }
  }
  await walkCore(join(cwd, 'progress', featureId))
  if (misplacedCore.length > 0) {
    console.log(chalk.yellow(
      `\n  ⚠ R18.13: .core.md fuera de progress/${featureId}/core/:\n` +
      misplacedCore.slice(0, 5).map(file => `     - ${file}`).join('\n') + '\n' +
      `     Movelo a progress/${featureId}/core/ para que promote y el cierre lo encuentren.\n`
    ))
  }

  if (emptyMatrix) {
    return {
      passed: false,
      emptyMatrix: true,
      errors: [`QA matrix sin tests — ticket no-código (documentación o similar): requiere exención humana explícita con motivo.`],
    }
  }

  // P-5: aviso (no bloqueante) de evidencia MCP cuando el ticket toca un
  // sistema con servidor MCP configurado.
  {
    const config = await readFile(join(cwd, 'harness.config.json'), 'utf8')
      .then(text => JSON.parse(text.replace(/^\uFEFF/, '')))
      .catch(() => null)
    if (config?.mcp?.servers && Object.keys(config.mcp.servers).length > 0) {
      const discovery = await readFile(join(cwd, 'progress', featureId, 'discovery.json'), 'utf8')
        .then(text => JSON.parse(text.replace(/^\uFEFF/, '')))
        .catch(() => null)
      const discoveryMd = await readFile(join(cwd, 'progress', featureId, 'discovery.md'), 'utf8').catch(() => '')
      const feature = await getByJiraId(featureId, cwd).catch(() => null)
      warnings.push(...mcpEvidenceWarnings({
        impl: implValidation.data,
        discovery: { ...(discovery ?? {}), md: discoveryMd },
        config,
        ticketText: `${feature?.name ?? ''} ${feature?.summary ?? ''}`,
      }))
    }
  }

  return {
    passed: true,
    errors: [],
    warnings,
    ...(derivedTestsRun ? { derived_tests_run: derivedTestsRun } : {}),
  }
}

// ─── Gate 3: Merge ────────────────────────────────────────────────────────────

// Una matriz con tests exige al menos un TC linkeado. La matriz vacía sí puede
// llegar al merge (exención humana de Gate 2), pero cero TCs con tests
// declarados es un falso verde: no hay nada que haya validado el ticket.
export function matrixDeclaresTests(qaMatrix) {
  return ((qaMatrix?.automated_tests?.length ?? 0) +
    (qaMatrix?.manual_tests?.length ?? 0)) > 0
}

export async function checkMergeGate(featureId, ticketId, cwd = process.cwd()) {
  await ensureTicketState(featureId, { cwd }).catch(() => {})
  // 1. La matriz es el contrato: validar solo sus TCs, no links históricos.
  const qaJsonPath = join(cwd, 'progress', featureId, 'qa_matrix.json')
  let qaMatrix = null
  if (await pathExists(qaJsonPath)) {
    try {
      qaMatrix = JSON.parse((await readFile(qaJsonPath, 'utf8')).replace(/^\uFEFF/, ''))
    } catch (err) {
      return {
        passed: false,
        errors: [`progress/${featureId}/qa_matrix.json ilegible: ${err.message}`],
      }
    }
  }

  if (qaMatrix) {
    // FLOW-05: el sello aprobado en Gate 1/2 debe seguir siendo el de la
    // matriz que se va a mergear. Sin esto, un cambio de `check` posterior a
    // Gate 2 mergeaba checks que el humano nunca aprobó. Los tickets legacy
    // sin hash registrado conservan el comportamiento anterior.
    const approvalState = await resolveMatrixApproval(featureId, qaMatrix, cwd).catch(() => null)
    const approvedHash = approvalState?.approval?.hash ?? approvalState?.recorded ?? null
    if (approvedHash && approvalState.currentHash !== approvedHash) {
      const delta = matrixDelta(approvalState.approval?.tests, qaMatrix)
      return {
        passed: false,
        errors: [
          `La QA matrix cambió después de la aprobación (Gate 1/2). Delta: ${formatMatrixDelta(delta)}.`,
          `Re-aprueba la matriz y re-corre Gate 2 antes del merge.`,
        ],
      }
    }
    const integrity = approvalIntegrityIssues(approvalState?.approval, qaMatrix)
    if (integrity.length > 0) {
      return {
        passed: false,
        errors: [
          'La aprobación de la QA matrix no coincide con los tests activos:',
          ...integrity.slice(0, 10).map(issue => `  - ${issue}`),
          `Re-aprueba la matriz y re-corre Gate 2 antes del merge.`,
        ],
      }
    }

    const playwrightSuite = await checkPlaywrightSuite(featureId, qaMatrix, cwd)
    if (playwrightSuite.errors.length > 0) {
      return { passed: false, errors: playwrightSuite.errors }
    }
    if (playwrightSuite.required && playwrightSuite.hash) {
      const approval = await readMatrixApproval(featureId, cwd).catch(() => null)
      if (!approval || approval.playwright_hash !== playwrightSuite.hash) {
        return {
          passed: false,
          errors: [
            'La suite Playwright cambió después de la aprobación. ' +
            `Re-aprueba con el menú de OpenCode: harness approve tests ${featureId}.`,
          ],
        }
      }
    }
    const declaresTests = matrixDeclaresTests(qaMatrix)

    // Matriz vacía: solo puede llegar al merge con una exención humana
    // registrada por Gate 2. Sin ese registro, el merge es un falso verde.
    if (!declaresTests) {
      const approval = await readMatrixApproval(featureId, cwd).catch(() => null)
      if (!approval?.exemption?.reason) {
        return {
          passed: false,
          errors: [
            'QA matrix vacía sin exención registrada. Re-corre Gate 2 con ' +
            '--exempt-tests --exempt-reason "<motivo>" antes de mergear.',
          ],
        }
      }
    }

    let linked
    try {
      linked = await getLinkedTestCases(ticketId)
    } catch (err) {
      return {
        passed: false,
        errors: [`No se pudieron leer los TCs de Jira: ${err.message}`],
      }
    }
    const plan = reconcileTestCases(qaMatrix, linked)

    // Defensa en profundidad: si la matriz declara tests, debe haber al menos
    // un TC activo. plan.missing ya cubre el caso normal, pero dejar el guard
    // explícito evita que un cambio futuro en reconcile abra un falso verde.
    if (declaresTests && plan.active.length === 0) {
      return {
        passed: false,
        errors: [
          `La matriz declara tests sin TC linkeado: ${plan.missing.join(', ') || 'ninguno'}. ` +
          `Re-corre harness approve tests para reconciliar los TCs.`,
        ],
      }
    }

    const pending = plan.active.filter(tc => !PASS_STATUSES.includes(tc.status))

    if (pending.length > 0) {
      displayBlockedMerge({
        pending,
        total: plan.active.length,
        passed: plan.active.length - pending.length,
      })
      return { passed: false, errors: ['Open test cases must be resolved before merge'] }
    }

    if (plan.missing.length > 0) {
      return {
        passed: false,
        errors: [
          `La matriz declara tests sin TC linkeado: ${plan.missing.join(', ')}. ` +
          `Re-corre harness approve docs y approve tests antes del merge.`,
        ],
      }
    }

    if (plan.retire.length > 0 || plan.manualOrphans.length > 0) {
      console.log(chalk.yellow(
        '\n  ⚠ TCs linkeados fuera de la matriz (no bloquean el merge): ' +
        [...plan.retire, ...plan.manualOrphans].map(tc => `${tc.id} ${tc.summary}`).join(', ')
      ))
      console.log(chalk.gray('    Re-corre Gate 2 para reconciliarlos o retíralos en Jira.\n'))
    }
    if (plan.update.length > 0) {
      console.log(chalk.yellow(
        `\n  ⚠ ${plan.update.length} TC(s) con campos distintos a la matriz. ` +
        `Re-corre Gate 2 para sincronizarlos.\n`
      ))
    }
  } else {
    // Fallback legado: sin qa_matrix.json no se puede proyectar la matriz.
    const validation = await validateAllTestCasesPassed(ticketId)
    if (!validation.canMerge) {
      displayBlockedMerge(validation)
      return { passed: false, errors: ['Open test cases must be resolved before merge'] }
    }
  }

  // 2. Check review output exists
  const reviewPath = join(cwd, 'progress', featureId, 'review.json')
  if (!await pathExists(reviewPath)) {
    return {
      passed: false,
      errors: [`Reviewer output not found: progress/${featureId}/review.json`],
    }
  }

  const reviewRaw = await readFile(reviewPath, 'utf8')
  const review = JSON.parse(reviewRaw.replace(/^\uFEFF/, ''))
  const implForScope = await readOutput('programador', featureId, cwd).catch(() => null)
  const deltaFiles = Array.isArray(review.delta_files) ? review.delta_files : []
  const useDelta = review.mode === 'delta' && deltaFiles.length > 0
  // `mode: delta` sin archivos listados (revisión re-disparada por docs/QA sin
  // cambios de producto) se comporta como full: no hay archivos excluidos.
  if (useDelta) {
    const norm = (p) => String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '').trim()
    const declared = new Set((implForScope?.files_modified ?? []).map(norm).filter(Boolean))
    const outside = deltaFiles.map(norm).filter(file => file && !declared.has(file))
    if (outside.length > 0) {
      return {
        passed: false,
        errors: [
          'Review delta incluye archivos fuera de impl.files_modified:',
          ...outside.map(file => `  - ${file}`),
          'Declara el archivo en impl.json o corrige delta_files.',
        ],
      }
    }
  }
  // Defensa en profundidad: Gate 2 ya exige evidencia terminal, pero un
  // `impl.json` editado después de Gate 2 no debe llegar al merge en verde.
  const mergeGateIssues = gateEvidenceIssues(implForScope?.gates ?? [], { cwd })
  if (mergeGateIssues.length > 0) {
    return {
      passed: false,
      errors: [
        'Gates declarados sin evidencia terminal:',
        ...mergeGateIssues.map(issue => `  - ${issue}`),
        'Re-corre Gate 2 después de corregir impl.gates[].',
      ],
    }
  }
  const scopeIssues = reviewScopeIssues(review, { featureId, impl: implForScope })
  if (scopeIssues.length > 0) {
    return {
      passed: false,
      errors: [
        'Reviewer reportó findings blocking fuera del alcance del ticket:',
        ...scopeIssues.map(issue => `  - ${issue}`),
        'Reclasifícalos como risk o cítalos contra un R/DA del ticket.',
      ],
    }
  }

  // Ola 6A: el contrato de reuso/patrones NO bloquea el merge (es review, no
  // gate). Se valida en discovery (validateReuseAssessment) y lo juzga el
  // reviewer con sus lentes; el merge solo verifica hechos de merge/aceptación.
  const blocking = blockingFindings(review)
  const risks = riskFindings(review)
  if (!review.approved || blocking.length > 0) {
    const shown = blocking.length > 0 ? blocking : normalizeFindings(review)
    return {
      passed: false,
      errors: [
        `Reviewer has not approved this feature.`,
        `Findings:\n${shown.map(f => `  - ${formatFinding(f)}`).join('\n') || '  - ninguno'}`,
      ],
    }
  }
  if (risks.length > 0) {
    console.log(chalk.yellow(`\n  ⚠ Reviewer dejó ${risks.length} risk(s) no bloqueante(s):`))
    for (const finding of risks) console.log(chalk.gray(`    - ${formatFinding(finding)}`))
  }
  const reviewLimitations = limitations(review)
  if (reviewLimitations.length > 0) {
    console.log(chalk.gray(`\n  · Reviewer declaró ${reviewLimitations.length} limitación(es) de su propia revisión:`))
    for (const item of reviewLimitations) console.log(chalk.gray(`    - ${item.description} [${item.impact}]`))
    if (reviewLimitations.some(item => item.impact === 'blocks_verdict')) {
      console.log(chalk.yellow(
        '  ⚠ Hay limitaciones que bloquean el veredicto; la review requiere verificación o waiver humano.'
      ))
    }
  }
  
  // Verificar architecture_compliance si existe
  if (review.architecture_compliance) {
    const violations = Object.entries(review.architecture_compliance)
      .filter(([, compliant]) => !compliant)
      .map(([decision]) => decision)

    if (violations.length > 0) {
      return {
        passed: false,
        errors: [
          `Architectural decisions violated: ${violations.join(', ')}`,
          `Findings:\n${normalizeFindings(review).map(f => `  - ${formatFinding(f)}`).join('\n') || '  - ninguno'}`,
        ],
      }
    }
  }

  // Gate 3 no resuelve defectos: verifica que Gate 2 los haya cerrado.
  const defects = await readDefects(featureId, cwd).catch(() => [])
  const open = openDefects(defects)
  const blockingKinds = new Set(['instrument_suspect', 'check_defect', 'product_failed', 'artifact_invalid'])
  const blockingDefects = open.filter(defect => blockingKinds.has(defect.kind))
  if (blockingDefects.length > 0) {
    return {
      passed: false,
      errors: [
        'Hay defectos abiertos que Gate 2 no cerró:',
        ...blockingDefects.slice(0, 10).map(defect =>
          `  - [${defect.kind}] ${defect.command ?? defect.artifact ?? defect.description ?? defect.id}`
        ),
        'Resuélvelos o revalida el instrumento y re-corré: harness approve tests ' + featureId,
      ],
    }
  }
  const advisoryDefects = open.filter(defect => !blockingKinds.has(defect.kind))
  if (advisoryDefects.length > 0) {
    console.log(chalk.yellow(
      `\n  ⚠ ${advisoryDefects.length} defecto(s) no bloqueante(s) siguen abiertos: ` +
      advisoryDefects.map(defect => defect.kind).join(', ')
    ))
  }

  return { passed: true, errors: [] }
}

// ─── Validate agent output schema ─────────────────────────────────────────────

export async function validateAgentOutput(role, featureId, retryCount = 0, cwd = process.cwd(), { recordDefect = true, gate = null } = {}) {
  const MAX_RETRIES = 2
  const schema = AGENT_OUTPUT_SCHEMAS[role]

  if (!schema) {
    // No schema defined for this role — accept any output
    return { valid: true, errors: [] }
  }

  // Auto-sync para implementer/programador (comparten impl.json): completa
  // files_modified con la carpeta del ticket antes de validar, para que el
  // reviewer y el merge vean el scope real aunque el agente solo declarase código.
  if (role === 'implementer' || role === 'programador') {
    try {
      const { syncImplFilesModified: sync } = await import('../state/progress.js')
      await sync(featureId, cwd)
    } catch { /* best-effort: la validación reporta lo que falte */ }
  }

  const artifactPath = relative(cwd, getOutputPath(role, featureId, cwd)).replace(/\\/g, '/')
  const recordDefectEntry = async (defect) => {
    if (!recordDefect) return
    await appendDefect(featureId, { ...defect, gate }, cwd).catch(() => {})
  }

  const output = await readOutput(role, featureId, cwd)
  if (!output) {
    const errors = [`No output found for role "${role}" on feature "${featureId}"`]
    await recordDefectEntry({
      kind: 'artifact_invalid',
      owner: role,
      description: `Falta el artefacto de salida del rol ${role}`,
      artifact: artifactPath,
      evidence: errors,
      next_action: `El rol ${role} debe escribir su artefacto y re-ejecutar`,
    })
    if (retryCount < MAX_RETRIES) {
      return { valid: false, errors, canRetry: true, retryCount }
    }
    return { valid: false, errors, canRetry: false, retryCount }
  }

  const result = schema.safeParse(output)
  if (!result.success) {
    const issues = result.error.issues.map(i => `  ${i.path.join('.')}: ${i.message}`)
    const errors = [`Schema validation failed for role "${role}":\n${issues.join('\n')}`]
    await recordDefectEntry({
      kind: 'artifact_invalid',
      owner: role,
      description: `El artefacto de ${role} no cumple el schema`,
      artifact: artifactPath,
      evidence: errors,
      next_action: `Corregir el artefacto con el error exacto y re-ejecutar ${role}`,
    })

    if (retryCount < MAX_RETRIES) {
      return { valid: false, errors, canRetry: true, retryCount }
    }
    return { valid: false, errors, canRetry: false, retryCount }
  }

  if (role === 'programador' || role === 'implementer') {
    const gateIssues = gateEvidenceIssues(result.data.gates ?? [], { cwd })
    if (gateIssues.length > 0) {
      const errors = [
        'Gates declarados sin evidencia válida:',
        ...gateIssues.map(issue => `  - ${issue}`),
        'Escribí la salida real en un archivo legible o agregá summary con exit_code y re-ejecutá.',
      ]
      await recordDefectEntry({
        kind: 'artifact_invalid',
        owner: role,
        description: `Evidencia de gates inválida en ${artifactPath}`,
        artifact: artifactPath,
        evidence: errors,
        next_action: 'Corregir impl.json/gates[] y la evidencia en disco, y re-ejecutar',
      })
      if (retryCount < MAX_RETRIES) {
        return { valid: false, errors, canRetry: true, retryCount }
      }
      return { valid: false, errors, canRetry: false, retryCount }
    }
  }

  if (role === 'reviewer') {
    const impl = await readOutput('programador', featureId, cwd).catch(() => null)
    const scopeIssues = reviewScopeIssues(result.data, { featureId, impl })
    if (scopeIssues.length > 0) {
      const errors = [
        'Reviewer reportó findings blocking fuera del alcance del ticket:',
        ...scopeIssues.map(issue => `  - ${issue}`),
      ]
      if (retryCount < MAX_RETRIES) {
        return { valid: false, errors, canRetry: true, retryCount }
      }
      return { valid: false, errors, canRetry: false, retryCount }
    }
  }

  if (role === 'reviewer' && result.data.approved === true) {
    const blocking = blockingFindings(result.data)
    if (blocking.length > 0) {
      const errors = [
        `Reviewer approved con ${blocking.length} finding(s) blocking:`,
        ...blocking.map(f => `  - ${formatFinding(f)}`),
      ]
      if (retryCount < MAX_RETRIES) {
        return { valid: false, errors, canRetry: true, retryCount }
      }
      return { valid: false, errors, canRetry: false, retryCount }
    }
  }

  return { valid: true, errors: [], data: result.data }
}

// ─── Display gate failure ─────────────────────────────────────────────────────

export function displayGateFailure(gate, errors) {
  console.log(chalk.red(`\n✗ Gate "${gate}" failed:\n`))
  for (const error of errors) {
    console.log(chalk.red(`  ${error}`))
  }
  console.log()
}

// ─── Display gate success ─────────────────────────────────────────────────────

export function displayGateSuccess(gate) {
  console.log(chalk.green(`\n✓ Gate "${gate}" passed\n`))
}
