import chalk from 'chalk'
import simpleGit from 'simple-git'
import { parseStashOriginBranch, isProtectedTooling } from '../git/branches.js'
import { pruneHarnessStashes, formatPruneResult } from '../git/stashPrune.js'

// ─── `harness stash` ────────────────────────────────────────────────────────
// El CLI stashea el árbol sucio antes de cada checkout (`harness-auto-stash`)
// y solo lo restaura para ramas de TICKET. Los stashes creados sobre la rama
// base (main/master) quedan huérfanos para siempre: trabajo real que
// desaparece de la vista. Este comando los expone y los devuelve sin destruir
// nada (nunca hace `stash drop`).

const MARKER = 'harness-auto-stash'

async function listStashes(cwd) {
  const git = simpleGit(cwd)
  const raw = await git.raw(['stash', 'list', '--format=%gd%x09%ci%x09%gs']).catch(() => '')
  return raw.split('\n').map(l => l.trim()).filter(Boolean).map(line => {
    const [ref, date, subject] = line.split('\t')
    const origin = parseStashOriginBranch(subject) ?? null
    return { ref, date, subject, origin, harness: subject?.includes(MARKER) ?? false }
  })
}

async function filesOf(cwd, ref) {
  const git = simpleGit(cwd)
  const raw = await git.raw(['stash', 'show', '--name-only', ref]).catch(() => '')
  return raw.split('\n').map(s => s.trim()).filter(Boolean)
}

function branchOf(cwd) {
  return simpleGit(cwd).revparse(['--abbrev-ref', 'HEAD']).catch(() => '')
}

export async function stashCommand(action, ref, options = {}) {
  const cwd = process.cwd()
  const git = simpleGit(cwd)
  if (!await git.checkIsRepo().catch(() => false)) {
    console.log(chalk.red('  No es un repo git\n'))
    process.exitCode = 1
    return
  }
  const current = (await branchOf(cwd)).trim()
  const stashes = await listStashes(cwd)
  const harnessStashes = stashes.filter(s => s.harness)

  if (!action || action === 'list') {
    if (!stashes.length) { console.log(chalk.gray('\n  Sin stashes\n')); return }
    console.log(chalk.cyan(`\n── harness stash [${current}] ──────────────────────────\n`))
    const orphan = harnessStashes.filter(s => s.origin === current)
    for (const s of stashes) {
      const tag = s.harness ? chalk.yellow('auto') : chalk.gray('user')
      const where = s.origin ? `on ${s.origin}` : 'origen ?'
      const here = s.origin === current ? chalk.green(' ← de esta rama') : ''
      console.log(`  ${chalk.bold(s.ref)}  ${tag}  ${where}  ${chalk.gray(s.date)}${here}`)
    }
    console.log()
    if (orphan.length) {
      console.log(chalk.yellow(`  ! ${orphan.length} stash(es) de esta rama sin restaurar.`))
      console.log(chalk.gray(`    Recuperar uno: harness stash apply ${orphan[0].ref}\n`))
    } else {
      console.log(chalk.gray('  Nada pendiente de esta rama.\n'))
    }
    return
  }

  if (action === 'show') {
    if (!ref) { console.log(chalk.red('  Falta el ref: harness stash show <stash@{n}>\n')); process.exitCode = 1; return }
    const files = await filesOf(cwd, ref)
    console.log(chalk.cyan(`\n── ${ref} ──\n`))
    files.forEach(f => console.log(`  ${f}`))
    console.log()
    const patch = await git.raw(['stash', 'show', '-p', ref]).catch(() => '')
    console.log(patch)
    return
  }

  if (action === 'apply') {
    if (!ref) { console.log(chalk.red('  Falta el ref: harness stash apply <stash@{n}>\n')); process.exitCode = 1; return }
    const entry = stashes.find(s => s.ref === ref) ?? stashes.find(s => s.ref.startsWith(ref))
    if (!entry) { console.log(chalk.red(`  Stash no encontrado: ${ref}\n`)); process.exitCode = 1; return }
    const files = await filesOf(cwd, entry.ref)
    const protectedFiles = files.filter(isProtectedTooling)
    if (options.dryRun) {
      console.log(chalk.cyan(`\n── dry-run: ${entry.ref} (${entry.origin ?? 'origen ?'}) ──\n`))
      files.forEach(f => console.log(`  ${f}`))
      if (protectedFiles.length > 0) {
        console.log(chalk.yellow('\n  ⚠ Este stash contiene tooling protegido: ' + protectedFiles.join(', ')))
        console.log(chalk.gray('    Para aplicarlo hazlo con: harness stash apply <ref> --include-tooling\n'))
      }
      console.log(chalk.gray('\n  No se aplicó nada (--dry-run). El stash se conserva.\n'))
      return
    }
    if (protectedFiles.length > 0 && options.includeTooling !== true) {
      console.log(chalk.yellow(`\n  ⚠ ${entry.ref} contiene tooling protegido:`))
      for (const f of protectedFiles) console.log(chalk.yellow(`    - ${f}`))
      console.log(chalk.gray(
        '\n  No se aplicó para no pisar prompts/comandos actuales. ' +
        'Si es intencional: harness stash apply ' + entry.ref + ' --include-tooling\n'
      ))
      process.exitCode = 1
      return
    }
    // Solo archivos versionados: node_modules/untracked no impiden un stash apply
    const trackedDirty = (await git.raw(['status', '--porcelain', '--untracked-files=no']).catch(() => ''))
      .split('\n').map(s => s.trim()).filter(Boolean)
    if (trackedDirty.length && !options.force) {
      console.log(chalk.red(`\n  Árbol sucio (${trackedDirty.length} archivo(s) versionado(s)): commiteá o usá --force.\n`))
      trackedDirty.slice(0, 10).forEach(f => console.log(chalk.gray(`    ${f}`)))
      console.log()
      process.exitCode = 1
      return
    }
    try {
      await git.raw(['stash', 'apply', entry.ref])
    } catch (err) {
      console.log(chalk.red(`  git stash apply falló: ${err.message}\n`))
      process.exitCode = 1
      return
    }
    const conflicts = (await git.raw(['diff', '--name-only', '--diff-filter=U']).catch(() => ''))
      .split('\n').map(s => s.trim()).filter(Boolean)
    if (conflicts.length) {
      console.log(chalk.yellow(`  ! Aplicado con conflictos en: ${conflicts.join(', ')}`))
      console.log(chalk.gray(`    El stash ${entry.ref} se conserva. Resuelve a mano o: harness doctor --fix\n`))
      process.exitCode = 1
      return
    }
    console.log(chalk.green(`  ✓ ${entry.ref} aplicado. El stash se conserva; bórralo con git stash drop ${entry.ref} cuando estés conforme.\n`))
    return
  }

  if (action === 'prune') {
    const result = await pruneHarnessStashes(cwd, {
      dryRun: options.dryRun === true,
      requireClean: false,
    })
    console.log(chalk.cyan('\n── harness stash prune ──────────────────────────────\n'))
    for (const line of formatPruneResult(result)) {
      const color = line.startsWith('conservado') ? chalk.gray : chalk.green
      console.log(color(`  ${line}`))
    }
    console.log(chalk.gray(
      '\n  Solo se borran stashes redundantes (contenido ya en HEAD o duplicados exactos). ' +
      'Nunca se aplica ni se reemplaza un archivo del working tree.\n'
    ))
    return
  }

  console.log(chalk.red(`  Acción desconocida: ${action} (usa list | show | apply | prune)\n`))
  process.exitCode = 1
}
