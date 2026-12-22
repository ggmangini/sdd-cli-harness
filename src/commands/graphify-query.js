import chalk from 'chalk'
import { loadConfig } from '../config/loader.js'
import { buildGraphifyContextResult } from '../graphify/context.js'
import { formatContextItems } from '../graphify/items.js'
import { resolveContextBudget, selectContextItems, filterByRelevance } from '../graphify/budget.js'
import { resolveGraphifyTarget } from '../graphify/target.js'
import { getActive } from '../state/featureList.js'

export async function graphifyQueryCommand(queryText, options = {}) {
  if (!queryText?.trim()) {
    console.log(chalk.red('\nUso: harness graphify-query "<texto>"\n'))
    process.exit(1)
  }

  const cwd = process.cwd()

  try {
    const { harness } = await loadConfig(cwd)
    const target = await resolveGraphifyTarget({ cwd, config: harness })
    const enabled = harness.graphify?.enabled !== false

    if (!enabled) {
      if (options.json) {
        console.log(JSON.stringify({ status: 'disabled', results: 0, errors: [] }, null, 2))
      } else {
        console.log(chalk.gray('\nGraphify está deshabilitado en harness.config.json.\n'))
      }
      return
    }

    const result = await buildGraphifyContextResult(
      queryText.trim(),
      'query',
      [],
      target
    )
    // Si hay un ticket activo, la consulta manual alimenta el cache/status del
    // ticket (el humano/agente no debería tener que ejecutar otra cosa).
    if (options.save !== false) {
      try {
        const active = await getActive(cwd).catch(() => null)
        if (active?.jira_id) {
          const { ensureGraphifyContextResult } = await import('../graphify/handoff.js')
          await ensureGraphifyContextResult({
            ticketId: active.jira_id,
            cwd,
            queryText: queryText.trim(),
            ticketType: 'task',
            projectId: harness.project?.jira_project ?? '',
            config: harness,
            refresh: true,
            enabled,
          })
        }
      } catch { /* best-effort: no romper la consulta interactiva */ }
    }
    const budget = resolveContextBudget(harness.graphify?.context ?? {})
    const selection = selectContextItems(filterByRelevance(result.items ?? [], budget), budget)

    if (options.json) {
      console.log(JSON.stringify({
        status: result.status,
        budget,
        included: selection.included.map(item => ({
          id: item.id,
          level: item.level,
          category: item.metadata?.category ?? null,
          chars: item.content.length,
        })),
        deferred: selection.deferred.map(entry => ({
          id: entry.item.id,
          level: entry.item.level,
          reason: entry.reason,
        })),
        errors: result.errors,
        text: selection.included.length > 0
          ? formatContextItems(selection.included)
            .replace('## [GRAPHIFY CONTEXT]', `## [GRAPHIFY CONTEXT: ${result.status.toUpperCase()}]`)
          : '',
      }, null, 2))
      if (result.status === 'degraded' || result.status === 'unavailable') process.exit(1)
      return
    }

    if (result.status === 'ready' || result.status === 'partial' || result.status === 'empty') {
      if (selection.included.length > 0) {
        const text = formatContextItems(selection.included)
          .replace('## [GRAPHIFY CONTEXT]', `## [GRAPHIFY CONTEXT: ${result.status.toUpperCase()}]`)
        console.log(text)
      } else if (result.status === 'empty') {
        console.log(chalk.gray('\nConsulta ejecutada: no hay resultados relevantes.\n'))
      } else if (selection.deferred.length > 0) {
        console.log(chalk.yellow(
          `\n## [GRAPHIFY CONTEXT: PARTIAL]\n\n` +
          `Ningún ítem entró completo en el presupuesto inline.\n`
        ))
      }
      if (selection.deferred.length > 0) {
        console.log(chalk.yellow(`\n  ${selection.deferred.length} ítem(s) fuera del presupuesto inline:`))
        for (const entry of selection.deferred) {
          console.log(chalk.gray(`    - ${entry.item.id} (${entry.reason})`))
        }
        console.log(chalk.gray('    Usa --json para ver IDs y motivos, o subí graphify.context.max_tokens.\n'))
      }
      if (result.status === 'partial') {
        console.log(chalk.yellow('\n  ⚠ Resultados parciales: algún nivel de Graphify falló.\n'))
        for (const error of result.errors) console.log(chalk.gray(`    - ${error.code}: ${error.message}`))
      }
      return
    }

    // degraded / unavailable: NO es "sin contexto"; la consulta no se pudo hacer.
    console.log(chalk.yellow(`\nGraphify ${result.status}: la consulta no se pudo ejecutar.`))
    console.log(chalk.gray('  Esto no significa "sin contexto".'))
    for (const error of result.errors) console.log(chalk.gray(`  - ${error.code}: ${error.message}`))
    console.log()
    process.exit(1)
  } catch (err) {
    console.log(chalk.red(`\nError: ${err.message}\n`))
    process.exit(1)
  }
}
