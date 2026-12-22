import chalk from 'chalk'
import fsExtra from 'fs-extra'
import { join } from 'path'
import {
  readGraphifyState,
  writeGraphifyState,
} from '../graphify/migrationState.js'
import {
  detectGraphifyMigration,
  rollbackGeneration,
  resolveCollections,
} from '../graphify/generations.js'
import { indexProject, pruneCoreCollection } from '../graphify/indexer.js'
import { resolveGraphifyTarget } from '../graphify/target.js'

const { readdir, readFile } = fsExtra

async function readCaches(cwd) {
  const out = []
  const tickets = await readdir(join(cwd, 'progress'), { withFileTypes: true }).catch(() => [])
  for (const entry of tickets) {
    if (!entry.isDirectory()) continue
    try {
      const raw = await readFile(join(cwd, 'progress', entry.name, 'graphify_context.status.json'), 'utf8')
      out.push({ ticket: entry.name, ...JSON.parse(raw.replace(/^\uFEFF/, '')) })
    } catch { /* sin cache */ }
  }
  return out
}

function envelope(ok, exit, data, { warnings = [], errors = [] } = {}) {
  return JSON.stringify({ ok, command: 'graphify-index', exit, data, warnings, errors }, null, 2)
}

// Comando graphify-index (M26.2). Sin flags: incremental. `--reindex` genera una
// nueva generación completa y solo la activa si verifica.
export async function graphifyIndexCommand(options = {}) {
  const cwd = process.cwd()
  const json = options.json === true
  const level = parseInt(options.level ?? 2, 10)
  const state = await readGraphifyState(cwd)

  if (options.check) {
    const caches = await readCaches(cwd)
    const migration = detectGraphifyMigration({ state, caches })
    const ok = !migration.needs_reindex
    if (json) console.log(envelope(ok, ok ? 0 : 1, migration))
    else {
      console.log(chalk.cyan('\n── graphify-index --check ──\n'))
      if (ok) console.log(chalk.green('  ✓ Índice al día.\n'))
      else {
        console.log(chalk.yellow('  Reindex pendiente:'))
        for (const reason of migration.reasons) console.log(chalk.yellow(`    - ${reason}`))
        console.log(chalk.gray('\n  Corré: harness graphify-index --reindex\n'))
      }
      if ((migration.stale_caches_count ?? 0) > 0) {
        console.log(chalk.yellow(`  ⚠ ${migration.stale_caches_count} cache(s) de ticket sin versión (se invalidan con doctor --fix; no requieren reindex del índice).`))
      }
    }
    process.exitCode = ok ? 0 : 1
    return
  }

  if (options.repairMetadata) {
    const { repairLegacyCoreMetadata } = await import('../migrations/graphify-legacy-metadata.js')
    const repaired = await repairLegacyCoreMetadata({ cwd })
    if (json) { console.log(envelope(true, 0, repaired)); return }
    console.log(chalk.cyan('\n── graphify-index --repair-metadata ──\n'))
    if (!repaired.available) console.log(chalk.yellow('  Chroma no disponible; no se reparó metadata.\n'))
    else if (repaired.updated === 0) console.log(chalk.green('  V Metadata del core ya consistente.\n'))
    else console.log(chalk.green(`  V Metadata reparada: ${repaired.updated} chunk(s).\n`))
    return
  }

  if (options.verify) {
    const colls = resolveCollections(state, state?.project ?? '')
    const data = {
      active_generation: state?.active_generation ?? 1,
      collections: colls,
      schema_version: state?.schema_version ?? null,
      chunker_version: state?.chunker_version ?? null,
      needs_reindex: state?.needs_reindex === true,
    }
    if (json) console.log(envelope(true, 0, data))
    else { console.log(chalk.cyan('\n── graphify-index --verify ──\n')); console.log(JSON.stringify(data, null, 2)) }
    return
  }

  if (options.rollback) {
    const next = rollbackGeneration({ state })
    if (next.rollback_error) {
      if (json) console.log(envelope(false, 1, { error: next.rollback_error }))
      else console.log(chalk.red('  ✗ No hay generación anterior verificada.'))
      process.exitCode = 1
      return
    }
    await writeGraphifyState(cwd, next)
    if (json) console.log(envelope(true, 0, { active_generation: next.active_generation }))
    else console.log(chalk.green(`  ✓ Rollback a generación ${next.active_generation}.\n`))
    return
  }

  if (options.prune === true) {
    const pruned = await pruneCoreCollection()
    if (json) console.log(envelope(true, 0, { pruned: pruned.deleted ?? 0 }))
    else console.log(chalk.green(`  ? Core purgado: ${pruned.deleted ?? 0} entrada(s) obsoleta(s).\n`))
    return
  }

  if (options.purge != null) {
    const target = Number(options.purge)
    if (target === Number(state?.active_generation ?? 1)) {
      const message = 'No se puede purgar la generación activa.'
      if (json) console.log(envelope(false, 1, { error: message }))
      else console.log(chalk.red(`  ✗ ${message}`))
      process.exitCode = 1
      return
    }
    const next = structuredClone(state ?? {})
    if (next.generations?.[String(target)]) {
      delete next.generations[String(target)]
      await writeGraphifyState(cwd, next)
    }
    if (json) console.log(envelope(true, 0, { purged: target }))
    else console.log(chalk.green(`  ✓ Generación ${target} purgada del estado.\n`))
    return
  }

  // Indexación: incremental por defecto; `--reindex`/`--generation` full.
  const reindex = options.reindex === true || options.generation != null
  const generation = options.generation != null ? Number(options.generation) : null
  if (options.all) {
    await indexProject(2, cwd, { reindex, generation, pruneCore: reindex })
    await indexProject(3, cwd, { reindex, generation, pruneCore: reindex })
  } else {
    await indexProject(level, cwd, { reindex, generation, pruneCore: reindex })
  }
  if (reindex) await pruneCoreCollection().catch(() => ({ deleted: 0 }))
  if (json) console.log(envelope(true, 0, { level, reindex, generation }))
}
