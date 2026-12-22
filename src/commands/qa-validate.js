import chalk from 'chalk'
import { join } from 'path'
import fsExtra from 'fs-extra'
import { loadConfig } from '../config/loader.js'
import { getActive, getByJiraId } from '../state/featureList.js'
import { readOutput } from '../state/progress.js'
import { resolveTicketContext, evaluateTicketContext } from '../state/ticketContext.js'
import { validateQaChecks, readQaValidation } from '../qa/qaValidation.js'
import { resolveQaReusePolicy } from '../qa/reusePolicy.js'
import { latestExecutions } from '../qa/executionLedger.js'
import { environmentFingerprint } from '../qa/environment.js'
import { changedFilesForImpact, selectMatrixTests } from '../qa/impact.js'
import { selectTests } from '../qa/selectTests.js'
import { appendDefect, resolveDefectsByKind } from '../state/defects.js'
import { trackCommand } from '../runtime/ticketTimeline.js'

const { pathExists, readFile } = fsExtra

export async function qaValidateCommand(ticketId = null, options = {}) {
  const cwd = process.cwd()
  try {
    const { harness } = await loadConfig(cwd)
    let featureId = ticketId
    if (!featureId) {
      const active = await getActive(cwd)
      if (!active) {
        console.log(chalk.red('\nNo active feature. Run: harness start <TICKET-ID>\n'))
        process.exit(1)
      }
      featureId = active.jira_id
    } else {
      const found = await getByJiraId(featureId, cwd)
      if (!found) {
        console.log(chalk.red(`\nFeature no encontrado: ${featureId}. Revisa feature_list.json.\n`))
        process.exit(1)
      }
    }

    trackCommand('qa-validate', featureId, cwd)
    const staticMode = options.check === true
    const selfTestMode = options.selfTest === true && !staticMode
    const probeMode = (options.probe === true || selfTestMode) && !staticMode
    if (selfTestMode) {
      const staticResult = await validateQaChecks(qaMatrix, cwd, {
        featureId,
        execute: false,
        recordHistory: false,
        contractMode: harness?.qa?.acceptance_contract ?? 'legacy',
        execution: harness?.qa?.execution ?? null,
      })
      if ((staticResult.check_defects ?? 0) > 0) {
        console.log(chalk.red('  ✗ Self-test: defectos estáticos en la matriz de checks:'))
        for (const issue of staticResult.issues ?? []) {
          console.log(chalk.yellow(`    - ${issue.check ?? 'check'}: ${issue.error ?? 'error'}`))
        }
        process.exit(1)
      }
    }
    const context = await resolveTicketContext({ ticketId: featureId, cwd, command: 'qa-validate' })
    const guard = evaluateTicketContext(context, { mode: staticMode ? 'read' : 'require' })
    if (!guard.ok) {
      console.log(chalk.red(`\n✗ ${guard.message}`))
      if (guard.hint) console.log(chalk.yellow(`  ${guard.hint}\n`))
      process.exit(1)
    }
    if (guard.warning) console.log(chalk.yellow(`  ⚠ ${guard.warning}`))

    const matrixPath = join(cwd, 'progress', featureId, 'qa_matrix.json')
    if (!await pathExists(matrixPath)) {
      console.log(chalk.red(`\n✗ No existe progress/${featureId}/qa_matrix.json. Corre Gate 1 primero.\n`))
      process.exit(1)
    }
    const qaMatrix = JSON.parse((await readFile(matrixPath, 'utf8')).replace(/^\uFEFF/, ''))
    console.log(chalk.cyan(`\n── Validación QA de checks: ${featureId} ─────────────\n`))

    if (options.status === true) {
      const latest = await latestExecutions(featureId, cwd)
      if (latest.size === 0) {
        console.log(chalk.gray('  Sin ejecuciones registradas.\n'))
        return
      }
      for (const [name, entry] of latest.entries()) {
        const mark = entry.status === 'passed' ? '✓' : (entry.status === 'timeout' ? '⏱' : '✗')
        console.log(`  ${mark} ${name}: ${entry.status} · ${entry.phase} · ${entry.source}${entry.certifiable ? ' · certifiable' : ''}`)
      }
      console.log()
      return
    }

    if (options.verify) {
      const { mapQualityChecks, runQualityChecks } = await import('../qa/qualityChecks.js')
      const { currentImplHash } = await import('../qa/executionLedger.js')
      const allQuality = mapQualityChecks({ config: harness })
      const name = String(options.verify).trim()
      const selected = allQuality.filter(check => check.name === name)
      if (selected.length === 0) {
        console.log(chalk.red(`\n  Quality check no declarado: ${name}\n`))
        console.log(chalk.gray('  Declara qa.quality[] en harness.config.json y vuelve a intentar.\n'))
        process.exit(1)
      }
      const implHash = await currentImplHash(featureId, cwd).catch(() => null)
      const result = await runQualityChecks(selected, cwd, { featureId, env: process.env, implHash })
      for (const r of result.results) {
        const mark = r.status === 'passed' ? '✓' : '✗'
        console.log(`  ${mark} ${r.name}: ${r.status}`)
        if (r.output && r.status !== 'passed') {
          console.log(chalk.gray(`    ${r.output.split('\n').slice(-6).join('\n    ')}`))
        }
      }
      if (result.results.some(r => r.status !== 'passed' && r.status !== 'skipped')) process.exitCode = 1
      return
    }

    let onlyNames = options.test ? [String(options.test)] : null
    let changedFiles = null
    if (options.affected === true || options.plan === true) {
      const impl = await readOutput('programador', featureId, cwd).catch(() => null)
        ?? await readOutput('implementer', featureId, cwd).catch(() => null)
      changedFiles = await changedFilesForImpact(cwd, null, {
        declaredOnly: true,
        filesModified: impl?.files_modified ?? [],
      }).catch(() => null)
    }
    if (options.plan === true) {
      const allTests = [...(qaMatrix?.automated_tests ?? []), ...(qaMatrix?.manual_tests ?? [])]
      const selection = selectTests({ tests: allTests, changedFiles, onlyNames })
      if (options.json) {
        console.log(JSON.stringify({ ok: true, command: 'qa-validate', exit: 0, data: selection, warnings: [], errors: [] }, null, 2))
        return
      }
      console.log(chalk.gray(`  Full: ${selection.full ? 'sí' : 'no'}`))
      console.log(chalk.gray(`  Afectados: ${selection.selected.map(t => `${t.name} (${t.reason})`).join(', ') || 'ninguno'}`))
      console.log(chalk.gray(`  Omitidos:  ${selection.skipped.map(t => `${t.name} (${t.reason})`).join(', ') || 'ninguno'}`))
      if (selection.unknown.length > 0) console.log(chalk.yellow(`  Unknown:   ${selection.unknown.map(t => t.name).join(', ')} (sin inputs)`))
      console.log()
      return
    }
    if (options.affected === true) {
      const selection = selectMatrixTests(qaMatrix, { changedFiles, onlyNames })
      if (!onlyNames) onlyNames = selection.selected.map(test => test.name).filter(Boolean)
    }

    const implPresent = await pathExists(join(cwd, 'progress', featureId, 'impl.json'))
    const preImplementation = options.preImplementation === true || !implPresent
    const reusePolicy = resolveQaReusePolicy({ surface: 'qa-validate', options })
    const environmentHash = environmentFingerprint({ config: harness, env: process.env }).hash
    const result = await validateQaChecks(qaMatrix, cwd, {
      featureId,
      write: !staticMode && !probeMode,
      execute: !staticMode,
      preImplementation: probeMode ? true : preImplementation,
      onlyNames,
      changedFiles,
      full: reusePolicy.full || (options.affected !== true && !onlyNames),
      reuse: reusePolicy.reuse,
      force: reusePolicy.force,
      contractMode: harness?.qa?.acceptance_contract ?? 'legacy',
      execution: harness?.qa?.execution ?? null,
      recordHistory: !staticMode && !probeMode,
      probe: probeMode,
      shell: harness?.qa?.shell ?? null,
      environmentHash,
    })
    // A-12: preflight de herramientas invocadas con npx.
    const { npxPackagesFromQaMatrix, validateToolVersions } = await import('../project/manifestValidation.js')
    const tools = await validateToolVersions(cwd, npxPackagesFromQaMatrix(qaMatrix)).catch(() => null)
    for (const warning of tools?.warnings ?? []) {
      console.log(chalk.yellow(`  ⚠ herramienta: ${warning}`))
    }
    if (!result.ranAny) {
      if (probeMode) {
        console.log(chalk.gray(
          `  ○ La matriz no tiene checks read-only para probar` +
          (result.probe_skipped ? ` (${result.probe_skipped} test(s) mutantes omitidos)` : '') + '.\n'
        ))
      } else {
        console.log(chalk.gray('  ○ La matriz no tiene checks ejecutables; nada que validar.\n'))
      }
      return
    }
    if (staticMode) {
      console.log(chalk.gray(
        `  Preflight estático: ${result.check_count} check(s) declarado(s) · defectos: ${result.check_defects}`
      ))
      console.log(chalk.gray('  Modo --check: no ejecutó checks ni escribió qa_validation.json\n'))
    } else if (probeMode) {
      console.log(chalk.gray(
        `  ${selfTestMode ? 'Self-test (static preflight + read-only)' : 'Probe read-only'}: ` +
        `${result.check_count} check(s) · defectos: ${result.check_defects} · ` +
        `instrumento sospechoso: ${result.instrument_suspect ?? 0} · not_run: ${result.not_run} · ` +
        `test(s) mutantes omitidos: ${result.probe_skipped ?? 0}`
      ))
      console.log(chalk.gray(`  Evidencia: progress/${featureId}/execution.jsonl (${selfTestMode ? 'self-test' : 'probe'}, no aceptación)\n`))
    } else {
      const planSummary = result.plan?.summary
      if (planSummary) {
        console.log(chalk.gray(
          `  [plan] ${planSummary.run} check(s) a ejecutar · ${planSummary.derived} derivado(s) · ` +
          `${planSummary.suite} suite(s)`
        ))
      }
      console.log(chalk.gray(
        `  Checks: ${result.results.length} · reutilizados: ${(result.results ?? []).filter(item => item.reused === true).length} · defectos: ${result.check_defects} · ` +
        `instrumento sospechoso: ${result.instrument_suspect ?? 0} · ` +
        `producto pendiente: ${result.product_pending} · not_run: ${result.not_run} · ` +
        `diferidos a Gate 2: ${result.deferred_count ?? 0} · ` +
        `presupuesto: ${result.budget_exceeded ? 'agotado' : 'ok'}`
      ))
      console.log(chalk.gray(`  Artefacto: progress/${featureId}/qa_validation.json`))
      if (preImplementation) {
        console.log(chalk.gray('  Sin impl.json: un fallo se clasifica como instrumento/entorno, no como producto.\n'))
      } else {
        console.log(chalk.gray('  Con impl.json: un fallo normal puede ser del producto; Gate 2 lo tratará.\n'))
      }
    }

    if ((result.check_defects ?? 0) > 0) {
      await appendDefect(featureId, {
        kind: 'check_defect',
        owner: 'qa',
        description: 'Defecto de contrato de check detectado en qa-validate',
        command: (result.issues ?? []).find(issue => issue.command)?.command ?? null,
        evidence: (result.issues ?? []).map(issue => issue.error ?? 'error').slice(0, 20),
        next_action: 'Corregir la QA matrix y re-aprobar si cambió',
      }, cwd).catch(() => {})
      console.log(chalk.red('  ✗ Defectos de contrato de check (no del producto):'))
      for (const issue of result.issues ?? []) {
        if (issue.kind && issue.kind !== 'check_defect') continue
        const where = issue.file
          ? ` [${issue.file}${issue.line ? `:${issue.line}` : ''}${issue.column ? `:${issue.column}` : ''}]`
          : (issue.line ? ` [línea ${issue.line}]` : '')
        console.log(chalk.yellow(`    - ${issue.check ?? 'check'}${where}: ${issue.error ?? 'error'}`))
      }
      console.log(chalk.yellow('\n  Corrige la QA matrix, re-aprueba si cambió y re-corre: harness qa-validate ' + featureId + '\n'))
      process.exit(1)
    }
    // Matriz sin check_defects: los check_defect previos quedaron corregidos;
    // cerrarlos para que no queden abiertos en defects.json.
    await resolveDefectsByKind(featureId, 'check_defect', {
      cwd,
      resolvedBy: 'qa-validate',
      resolution: 'matrix_fixed',
    }).catch(() => {})

    if ((result.instrument_suspect ?? 0) > 0) {
      await appendDefect(featureId, {
        kind: 'instrument_suspect',
        owner: 'qa',
        description: 'Check(s) fallaron antes de implementar: no se atribuye al producto',
        command: (result.issues ?? []).find(issue => issue.kind === 'instrument_suspect' && issue.command)?.command ?? null,
        evidence: (result.issues ?? [])
          .filter(issue => issue.kind === 'instrument_suspect')
          .map(issue => issue.error ?? 'falló')
          .slice(0, 20),
        next_action: 'Corregir el check o declarar precondition en la QA matrix',
      }, cwd).catch(() => {})
      console.log(chalk.yellow('  ⚠ Instrumentos sospechosos (fallaron antes de implementar):'))
      for (const issue of result.issues ?? []) {
        if (issue.kind !== 'instrument_suspect') continue
        const where = issue.file ? ` [${issue.file}${issue.line ? `:${issue.line}` : ''}]` : ''
        console.log(chalk.yellow(
          `    - ${issue.check ?? 'check'}${where}: ${issue.error ?? 'falló'}` +
          (issue.command ? ` — \`${issue.command}\`` : '')
        ))
      }
      console.log(chalk.yellow(
        '\n  No es un fallo del producto: corrige el check en progress/' + featureId +
        '/qa_matrix.json, re-aprueba si cambió y re-corre.\n'
      ))
      process.exit(1)
    }

    if ((result.deferred_count ?? 0) > 0) {
      console.log(chalk.gray(
        `  ○ ${result.deferred_count} check(s) de suite diferidos a Gate 2: ` +
        'su resultado depende de la suite, que la etapa QA no ejecuta.\n'
      ))
    }

    if (result.budget_exceeded) {
      console.log(chalk.yellow(
        '\n  ⏸ Presupuesto de ejecución agotado: hay checks que no se ejecutaron. ' +
        'No es un fallo del producto. Ajusta qa.execution.gate_budget_ms/block_budget_ms, ' +
        'acota el alcance con --affected/--test o declara timeout_ms.\n'
      ))
      process.exit(1)
    }

    if (staticMode) {
      console.log(chalk.green('  ✓ Contrato de checks válido (preflight estático).\n'))
      console.log(chalk.gray('  Para ejecutar la etapa QA completa: harness qa-validate ' + featureId + '\n'))
    } else if (probeMode) {
      console.log(chalk.green(`  ✓ ${selfTestMode ? 'Self-test read-only válido' : 'Probe read-only válido'}: el instrumento coincide con la realidad observada.\n`))
      console.log(chalk.gray('  No es evidencia de aceptación. Gate 2 sigue siendo el ejecutor autoritativo.\n'))
    } else {
      console.log(chalk.green('  ✓ Contrato de checks válido. Gate 2 puede ejecutarlos.\n'))
      if (options.verbose && (result.product_pending ?? 0) > 0) {
        console.log(chalk.gray('  (product_pending es esperado antes de implementar; no es un defecto de check.)\n'))
      }
    }
  } catch (err) {
    console.log(chalk.red(`\n✗ harness qa-validate falló: ${err.message}\n`))
    process.exit(1)
  }
}
