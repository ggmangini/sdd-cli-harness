import chalk from 'chalk'
import fsExtra from 'fs-extra'
const { pathExists, ensureDir } = fsExtra
import { join, dirname } from 'path'
import simpleGit from 'simple-git'
import { readList } from '../state/featureList.js'
import {
  detectPending,
  applyPending,
  applyMigration,
  listMigrations,
  readAppliedMigrations,
} from '../migrations/registry.js'

// ─── harness migrate: layout plano → progress/<TICKET>/ ─────────────────────
// Mueve artefactos del layout viejo (progress/*_<T>.*, specs/<T>/,
// progress/playwright_<T>/) a la carpeta del ticket. Directo y por ticket:
// exige árbol limpio (git es el backup), --dry-run lista sin mover,
// aborta por ticket ante colisión, verifica con doctor al final.
//
// Además (WP0.5) despacha a las migraciones versionadas del registry con
// --check / --apply / --only / --json. Sin flags mantiene el layout legacy.
//
// Puro y testeado: planMigration(cwd) retorna la lista de movimientos sin
// ejecutar. Impuro: migrateCommand.

const FLAT_MD = [
  ['discovery', '.md'], ['discovery', '.json'],
  ['context', '.md'], ['proposals', '.md'], ['arch_diff', '.md'],
  ['roast', '.md'], ['blocked', '.md'],
  ['qa_matrix', '.md'], ['qa_matrix', '.json'],
  ['impl', '.json'], ['review', '.json'],
]

function flatName(kind, ext, ticketId) {
  return `${kind}_${ticketId}${ext}`
}

function newName(kind, ext) {
  return `${kind}${ext}`
}

export async function planMigration(cwd = process.cwd()) {
  const features = await readList(cwd).catch(() => [])
  const moves = [] // { from, to, ticketId, kind }
  const warnings = []

  for (const f of features) {
    const tid = f.jira_id
    for (const [kind, ext] of FLAT_MD) {
      const from = join('progress', flatName(kind, ext, tid))
      if (await pathExists(join(cwd, from))) {
        const to = join('progress', tid, newName(kind, ext))
        moves.push({ from, to, ticketId: tid, kind: 'file' })
      }
    }
    // Directorio playwright_<T> → <T>/playwright
    if (await pathExists(join(cwd, 'progress', `playwright_${tid}`))) {
      moves.push({
        from: join('progress', `playwright_${tid}`),
        to: join('progress', tid, 'playwright'),
        ticketId: tid, kind: 'dir',
      })
    }
    // specs/<T>/ → <T>/specs (+ .core.md incluido por ser dir completo)
    if (await pathExists(join(cwd, 'specs', tid))) {
      moves.push({
        from: join('specs', tid),
        to: join('progress', tid, 'specs'),
        ticketId: tid, kind: 'dir',
      })
    }
  }

  // fail_<TC>.md + drafts: resuelven padre por test_cases, luego cabecera.
  const { readdir, readFile } = await import('fs/promises')
  let top = []
  try {
    top = (await readdir(join(cwd, 'progress'), { withFileTypes: true }))
      .filter(e => e.isFile()).map(e => e.name)
  } catch { /* sin progress */ }
  const byTc = new Map()
  for (const feat of features) {
    for (const tc of feat.test_cases ?? []) byTc.set(tc, feat.jira_id)
  }
  for (const name of top) {
    const m = name.match(/^fail_(.+)\.(md|draft\.json)$/)
    if (!m) continue
    const [, tcId, ext] = m
    let parent = byTc.get(tcId) ?? null
    if (!parent) {
      try {
        const text = await readFile(join(cwd, 'progress', name), 'utf8')
        const hm = text.match(/Padre:\s*([A-Za-z0-9-]+)/)
        if (hm) parent = hm[1]
      } catch { /* ilegible: se reporta */ }
    }
    if (!parent) {
      warnings.push(`${name}: sin padre resoluble — se queda en plano`)
      continue
    }
    moves.push({
      from: join('progress', name),
      to: join('progress', parent, 'fails', ext === 'md' ? `${tcId}.md` : `${tcId}.draft.json`),
      ticketId: parent, kind: 'file',
    })
  }

  return { moves, warnings }
}

async function dirtyFiles(cwd) {
  const git = simpleGit(cwd)
  if (!await git.checkIsRepo().catch(() => false)) return []
  const st = await git.status().catch(() => null)
  if (!st) return []
  return [
    ...(st.modified ?? []), ...(st.created ?? []), ...(st.deleted ?? []),
    ...(st.renamed ?? []).map(r => `${r.from}→${r.to}`),
    ...(st.not_added ?? []), ...(st.staged ?? []),
  ]
}

// Aplica los movimientos de layout. Devuelve {moved, skipped, failures}.
async function applyLayoutMoves(cwd, moves, { dryRun = false, log = () => {} } = {}) {
  const git = simpleGit(cwd)
  const byTicket = new Map()
  for (const m of moves) {
    if (!byTicket.has(m.ticketId)) byTicket.set(m.ticketId, [])
    byTicket.get(m.ticketId).push(m)
  }

  let moved = 0
  let skipped = 0
  const failures = []
  for (const [tid, list] of byTicket) {
    const collision = []
    for (const m of list) {
      if (await pathExists(join(cwd, m.to))) collision.push(m.to)
    }
    if (collision.length > 0) {
      log(`  ○ ${tid}: omitido — destino existe:`)
      for (const c of collision) log(`    - ${c}`)
      skipped += list.length
      continue
    }
    for (const m of list) {
      log(`  ${dryRun ? '○' : '✓'} ${m.from} → ${m.to}`)
      if (dryRun) { moved++; continue }
      await ensureDir(join(cwd, dirname(m.to)))
      const tracked = await git.checkIsRepo().catch(() => false) &&
        (await git.raw(['ls-files', '--error-unmatch', m.from]).catch(() => null)) !== null
      try {
        if (tracked) await git.mv(m.from, m.to)
        else {
          const { rename } = await import('fs/promises')
          await rename(join(cwd, m.from), join(cwd, m.to))
        }
        // Limpieza de dirs vacíos legacy (playwright_<T>, specs/<T>).
        if (m.kind === 'dir') {
          const { readdir, rmdir } = await import('fs/promises')
          try {
            if ((await readdir(join(cwd, m.from))).length === 0) await rmdir(join(cwd, m.from))
          } catch { /* no vacío o ya movido */ }
        }
        moved++
      } catch (err) {
        failures.push(`${m.from}: ${err.message}`)
        break
      }
    }
  }
  return { moved, skipped, failures }
}

// ─── Registry (WP0.5) ───────────────────────────────────────────────────────

function jsonEnvelope(ok, exit, data, { warnings = [], errors = [] } = {}) {
  return JSON.stringify({ ok, command: 'migrate', exit, data, warnings, errors }, null, 2)
}

async function runRegistry(cwd, options) {
  const json = options.json === true
  const only = options.only ? String(options.only) : null

  if (only && !listMigrations().some(m => m.id === only)) {
    const message = `Migración desconocida: ${only}`
    if (json) console.log(jsonEnvelope(false, 1, {}, { errors: [{ code: 'unknown_migration', message }] }))
    else console.log(chalk.red(`  ✗ ${message}`))
    process.exitCode = 1
    return
  }

  const pending = await detectPending(cwd)
  const layout = await planMigration(cwd)

  // ── --check: detecta, no escribe; exit 1 si hay pendientes ──
  if (options.check) {
    const pendingFiltered = only ? pending.filter(id => id === only) : pending
    const layoutMoves = only ? [] : layout.moves
    const ok = pendingFiltered.length === 0 && layoutMoves.length === 0
    const data = {
      pending: pendingFiltered,
      applied: await readAppliedMigrations(cwd),
      layout_moves: layoutMoves.map(m => `${m.from} → ${m.to}`),
    }
    const warnings = only ? [] : layout.warnings
    if (json) {
      console.log(jsonEnvelope(ok, ok ? 0 : 1, data, { warnings, errors: [] }))
    } else {
      console.log(chalk.cyan('\n── harness migrate --check ──\n'))
      if (ok) console.log(chalk.green('  ✓ Nada pendiente.\n'))
      else {
        if (pendingFiltered.length) {
          console.log(chalk.yellow('  Migraciones pendientes:'))
          for (const id of pendingFiltered) console.log(chalk.yellow(`    - ${id}`))
        }
        if (layoutMoves.length) {
          console.log(chalk.yellow('  Layout pendiente:'))
          for (const m of layoutMoves) console.log(chalk.yellow(`    - ${m.from} → ${m.to}`))
        }
        console.log(chalk.gray('\n  Aplicá con: harness migrate --apply\n'))
      }
    }
    process.exitCode = ok ? 0 : 1
    return
  }

  // ── --dry-run: muestra acciones, no escribe ──
  if (options.dryRun && !options.apply && !only) {
    const plans = []
    for (const id of pending) {
      const m = listMigrations().find(x => x.id === id)
      if (m) plans.push({ id, ...(await m.plan(cwd)) })
    }
    const data = { pending, plans, layout_moves: layout.moves.map(m => `${m.from} → ${m.to}`) }
    if (json) {
      console.log(jsonEnvelope(true, 0, data, { warnings: layout.warnings, errors: [] }))
    } else {
      console.log(chalk.cyan('\n── harness migrate --dry-run ──\n'))
      for (const p of plans) {
        console.log(chalk.gray(`  ${p.id}:`))
        for (const a of p.actions) console.log(chalk.gray(`    - ${a}`))
        for (const w of p.warnings ?? []) console.log(chalk.yellow(`    ⚠ ${w}`))
      }
      for (const m of layout.moves) console.log(chalk.gray(`  ○ ${m.from} → ${m.to}`))
      if (plans.length === 0 && layout.moves.length === 0) console.log(chalk.green('  ✓ Nada que migrar.\n'))
    }
    return
  }

  // ── --apply / --only: aplica (exige árbol limpio salvo --allow-dirty) ──
  if (!options.allowDirty) {
    const dirty = await dirtyFiles(cwd)
    if (dirty.length > 0) {
      const message = `Árbol sucio (${dirty.length} archivo(s)) — commitea o usá --allow-dirty`
      if (json) console.log(jsonEnvelope(false, 1, { dirty }, { errors: [{ code: 'dirty_tree', message }] }))
      else {
        console.log(chalk.red(`  ✗ ${message}`))
        for (const d of dirty.slice(0, 15)) console.log(chalk.gray(`    - ${d}`))
      }
      process.exitCode = 1
      return
    }
  }

  const results = only ? [await applyMigration(cwd, only)] : await applyPending(cwd)
  const layoutResult = (only || layout.moves.length === 0)
    ? { moved: 0, skipped: 0 }
    : await applyLayoutMoves(cwd, layout.moves, { dryRun: false })

  const ok = results.every(r => r.verified) && (layoutResult.failures?.length ?? 0) === 0
  const data = {
    migrations: results.map(r => ({
      id: r.id,
      applied: r.result?.applied === true,
      verified: r.verified,
      backup: r.result?.backup ?? null,
      removed: r.result?.removed ?? undefined,
    })),
    layout: layoutResult,
  }
  if (json) {
    console.log(jsonEnvelope(ok, ok ? 0 : 1, data, { errors: [] }))
  } else {
    console.log(chalk.cyan('\n── harness migrate --apply ──\n'))
    if (results.length === 0) console.log(chalk.green('  ✓ Sin migraciones pendientes.'))
    for (const r of results) {
      const mark = r.verified ? chalk.green('✓') : chalk.red('✗')
      console.log(`  ${mark} ${r.id}${r.result?.applied ? ` (backup: ${r.result.backup ?? 'no'})` : ' (sin cambios)'}`)
    }
    if (!only) console.log(chalk.green(`  Layout: ${layoutResult.moved} movido(s), ${layoutResult.skipped} omitido(s)`))
    console.log()
  }
  process.exitCode = ok ? 0 : 1
}

// ─── Comando ────────────────────────────────────────────────────────────────

export async function migrateCommand(options = {}) {
  const cwd = process.cwd()

  // Flags aditivos del registry (WP0.5). Sin flags: layout legacy.
  if (options.check || options.apply || options.only || options.dryRun || options.json) {
    return runRegistry(cwd, options)
  }

  // ── Layout legacy (comportamiento actual) ──
  console.log(chalk.cyan('\n── harness migrate: layout plano → progress/<TICKET>/ ──\n'))

  if (!await pathExists(join(cwd, 'progress'))) {
    console.log(chalk.green('  ✓ Nada que migrar.\n'))
    return
  }

  const dirty = await dirtyFiles(cwd)
  if (dirty.length > 0) {
    console.log(chalk.red('  ✗ Árbol sucio — commitea o descarta antes de migrar (git es tu backup).'))
    for (const d of dirty.slice(0, 15)) console.log(chalk.gray(`    - ${d}`))
    if (dirty.length > 15) console.log(chalk.gray(`    ... (+${dirty.length - 15} más)\n`))
    process.exitCode = 1
    return
  }

  const { moves, warnings } = await planMigration(cwd)
  for (const w of warnings) console.log(chalk.yellow(`  ⚠ ${w}`))
  if (moves.length === 0) {
    console.log(chalk.green('  ✓ Nada que migrar.\n'))
    return
  }

  const result = await applyLayoutMoves(cwd, moves, { log: (line) => console.log(chalk.gray(line)) })

  // Limpieza: dirs legacy vacíos conocidos.
  const { readdir, rmdir } = await import('fs/promises')
  for (const d of ['specs']) {
    try {
      const abs = join(cwd, d)
      if ((await readdir(abs)).length === 0) {
        await rmdir(abs)
        console.log(chalk.gray(`  ○ dir vacío eliminado: ${d}/`))
      }
    } catch { /* con contenido o sin dir */ }
  }

  console.log(chalk.green(`\n  ✓ Migrados: ${result.moved} | omitidos: ${result.skipped}\n`))
  console.log(chalk.cyan('  Verifica con: harness doctor (y commitea el movimiento por ticket)\n'))
}
