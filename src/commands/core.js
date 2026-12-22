import chalk from 'chalk'
import inquirer from 'inquirer'
import { listCoreArtifacts, readCoreArtifact, formatCoreList, filterCoreEntries } from '../graphify/core.js'
import { loadGraph, rebuildGraph, relationsFor, addRelation } from '../graphify/graph.js'
import { auditCore } from '../graphify/audit.js'
import { retireCoreArtifact } from '../graphify/retire.js'
import { VALID_CATEGORIES } from '../graphify/validator.js'

export async function coreCommand(action = 'list', name = null, options = {}, target = null) {
  const category = options.category ?? null
  if (category && !VALID_CATEGORIES.includes(category)) {
    console.log(chalk.red(`\nCategoría inválida: "${category}". Válidas: ${VALID_CATEGORIES.join(', ')}\n`))
    process.exit(1)
  }

  try {
    if (!action || action === 'list') {
      const entries = await listCoreArtifacts({ category })
      const visible = filterCoreEntries(entries, {
        status: options.status ?? null,
        includeRetired: options.includeRetired === true,
      })
      if (options.json) {
        console.log(JSON.stringify(visible, null, 2))
        return
      }
      console.log(chalk.cyan('\n── Core global ─────────────────────────────────────\n'))
      console.log(formatCoreList(visible))
      console.log()
      return
    }

    if (action === 'audit') {
      const audit = await auditCore()
      if (options.json) {
        console.log(JSON.stringify(audit, null, 2))
        return
      }
      console.log(chalk.cyan('\n── Auditoría del core ──────────────────────────────\n'))
      console.log(`  Nodos: ${audit.total} · ` +
        `componentes ${audit.counts.component ?? 0} · ` +
        `lecciones ${audit.counts.lesson ?? 0} · ` +
        `guías ${audit.counts.guideline ?? 0} · ` +
        `decisiones ${audit.counts.decision ?? 0}`)
      if (audit.docs.length) {
        console.log('\n  Documentos candidatos:')
        for (const d of audit.docs) console.log(`    - ${d.path}: ${d.sections} sección(es)`)
      }
      if (audit.metadata_issues?.length) {
        console.log(chalk.yellow('\n  Metadata incompleta:'))
        for (const issue of audit.metadata_issues) {
          console.log(chalk.yellow(`    - ${issue.id}: ${issue.code}`))
        }
      }
      if (audit.divergences?.length) {
        console.log(chalk.yellow('\n  Divergencias fuente↔core:'))
        for (const divergence of audit.divergences) {
          console.log(chalk.yellow(`    - ${divergence.id}: ${divergence.code} (${divergence.source})`))
        }
      }
      if (audit.retired?.length) {
        console.log(chalk.gray(`\n  Retirados: ${audit.retired.length}`))
      }
      if (audit.warnings.length) {
        console.log(chalk.yellow('\n  Avisos:'))
        for (const w of audit.warnings) console.log(chalk.yellow(`    - ${w}`))
      }
      console.log()
      return
    }

    if (action === 'retire') {
      if (!name) {
        console.log(chalk.red('\nFalta el nombre: harness core retire <nombre> --reason "<motivo>"\n'))
        process.exit(1)
      }
      if (!String(options.reason ?? '').trim()) {
        console.log(chalk.red('\nRetirar un artefacto requiere --reason "<motivo>".\n'))
        process.exit(1)
      }
      if (options.nonInteractive === true && options.approve !== true) {
        console.log(chalk.red('\nModo no interactivo: falta --approve.\n'))
        process.exit(1)
      }
      if (options.approve !== true) {
        if (!process.stdin.isTTY) {
          console.log(chalk.red('\nSin TTY: usá --approve para confirmar el retiro.\n'))
          process.exit(1)
        }
        const answer = await inquirer.prompt([{
          type: 'confirm',
          name: 'ok',
          default: false,
          message: `¿Retirar ${name}${options.version ? ` ${options.version}` : ''} del core?`,
        }])
        if (!answer.ok) {
          console.log(chalk.yellow('\nCancelado.\n'))
          return
        }
      }
      const result = await retireCoreArtifact(name, {
        category,
        version: options.version ?? null,
        reason: options.reason,
        retiredBy: process.env.USER ?? process.env.USERNAME ?? 'unknown',
      })
      if (options.json) {
        console.log(JSON.stringify(result, null, 2))
        return
      }
      if (result.noop) {
        console.log(chalk.yellow(`\n○ ${name} ya estaba retirado.\n`))
        return
      }
      console.log(chalk.green(
        `\n✓ ${result.artifact.name} ${result.artifact.version} retirado` +
        (result.updatedChunks ? ` (${result.updatedChunks} chunk(s) actualizados)` : '') + '\n'
      ))
      return
    }

    if (action === 'relate') {
      if (!name || !target) {
        console.log(chalk.red('\nUso: harness core relate <origen> <destino> --type <tipo>\n'))
        process.exit(1)
      }
      const rel = await addRelation(name, target, { type: options.type ?? 'related' })
      console.log(chalk.green(`\n✓ ${rel.from} --[${rel.type}]--> ${rel.to}\n`))
      return
    }

    if (action === 'graph') {
      // El disco es la fuente de verdad: reconstruye para no mostrar aristas
      // fantasma de versiones viejas del parser.
      const graph = await rebuildGraph()
      if (options.json) {
        console.log(JSON.stringify(graph, null, 2))
        return
      }
      console.log(chalk.cyan('\n── Grafo del core ───────────────────────────────────\n'))
      console.log(`  Nodos: ${graph.nodes.length} · Aristas: ${graph.edges.length}\n`)
      for (const edge of graph.edges) {
        console.log(`  ${edge.from} --[${edge.type}]--> ${edge.to}${edge.resolved ? '' : ' (sin resolver)'}`)
      }
      console.log()
      return
    }

    if (action === 'show') {
      if (!name) {
        console.log(chalk.red('\nFalta el nombre: harness core show <nombre>\n'))
        process.exit(1)
      }
      const artifact = await readCoreArtifact(name, { category, version: options.version ?? null })
      if (options.json) {
        console.log(JSON.stringify(artifact, null, 2))
        return
      }
      console.log(chalk.cyan(
        `\n── [${artifact.category}] ${artifact.name} ${artifact.version} ` +
        `(${artifact.status})${artifact.applies_to ? ` · ${artifact.applies_to}` : ''} ──\n`
      ))
      if (artifact.status === 'retired') {
        console.log(chalk.yellow(
          `Retirado: ${artifact.retired_at ?? 'sin fecha'}` +
          (artifact.retired_reason ? ` — ${artifact.retired_reason}` : '') + '\n'
        ))
      }
      console.log(artifact.content)
      const existing = await loadGraph()
      if (!existing.nodes.length) await rebuildGraph().catch(() => {})
      const rel = await relationsFor(name)
      if (rel.outgoing.length || rel.incoming.length) {
        console.log(chalk.cyan('\n── Relaciones ───────────────────────────────────────\n'))
        for (const e of rel.outgoing) console.log(`  → ${e.type}: ${e.to}`)
        for (const e of rel.incoming) console.log(`  ← ${e.type}: ${e.from}`)
      }
      console.log(chalk.gray(`\n  Archivo: ${artifact.path}\n`))
      return
    }

    console.log(chalk.red(`\nAcción desconocida: ${action}. Usa: core list | show <nombre> | graph | relate | audit | retire\n`))
    process.exit(1)
  } catch (err) {
    console.log(chalk.red(`\nError: ${err.message}\n`))
    process.exit(1)
  }
}
