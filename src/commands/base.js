import chalk from 'chalk'
import simpleGit from 'simple-git'
import { loadConfig } from '../config/loader.js'
import { loadProjectBoundary, normalizeProjectPath, isSourcePath } from '../project/scope.js'
import { isExcluded } from './mergeScope.js'
import { isProtectedTooling } from '../git/branches.js'

// ─── `harness base <action>` ─────────────────────────────────────────────────
// Integra cambios de proyecto/base en la rama base antes de crear/resumir una
// rama de ticket. Acepta cualquier conjunto explícito de archivos (config,
// docs, compose, dependencias, código compartido): no hay nombres especiales.
// Nunca commitea el resto del árbol sucio ni stashea la config compartida.

function normalizePaths(raw = []) {
  const out = []
  for (const value of raw ?? []) {
    const norm = normalizeProjectPath(value)
    if (!norm) continue
    if (norm.startsWith('/') || /^[A-Za-z]:/.test(norm) || norm.split('/').includes('..')) {
      return { error: `Ruta inválida (debe ser relativa al repo): ${value}` }
    }
    if (!out.includes(norm)) out.push(norm)
  }
  return { paths: out }
}

export async function baseCommand(action, paths = [], options = {}) {
  const cwd = process.cwd()
  const cmd = String(action ?? '').trim()
  if (cmd !== 'commit') {
    console.log(chalk.red('\nUso: harness base commit <archivos...> [--message "<mensaje>"]\n'))
    console.log(chalk.gray('  Integra SOLO esos archivos en la rama base antes de crear la rama del ticket.\n'))
    process.exitCode = 1
    return
  }

  const git = simpleGit(cwd)
  if (!await git.checkIsRepo().catch(() => false)) {
    console.log(chalk.red('\n  No es un repo git\n'))
    process.exitCode = 1
    return
  }

  const { harness } = await loadConfig(cwd).catch(() => ({ harness: {} }))
  const baseName = String(harness?.project?.base_branch ?? 'main').trim() || 'main'
  const current = (await git.revparse(['--abbrev-ref', 'HEAD']).catch(() => '')).trim()
  if (current !== baseName) {
    console.log(chalk.red(
      `\n✗ harness base commit debe correr en la rama base "${baseName}" (rama actual: "${current || '?'}").\n`
    ))
    console.log(chalk.yellow(
      '  Si el cambio pertenece a este ticket, declaralo en su contrato/impl y revisalo en su rama. ' +
      `Si es un cambio de proyecto/base, cambia a ${baseName} (o integralo desde la base) y re-corre.\n`
    ))
    process.exitCode = 1
    return
  }

  const parsed = normalizePaths(paths)
  if (parsed.error) {
    console.log(chalk.red(`\n✗ ${parsed.error}\n`))
    process.exitCode = 1
    return
  }
  if (parsed.paths.length === 0) {
    console.log(chalk.red('\n✗ Indicá explícitamente qué archivos integrar: harness base commit <archivos...>\n'))
    process.exitCode = 1
    return
  }

  const boundary = await loadProjectBoundary(cwd).catch(() => null)
  for (const file of parsed.paths) {
    if (isProtectedTooling(file) || isExcluded(file)) {
      console.log(chalk.red(`\n✗ No se commitea tooling generado ni archivos excluidos/secreto: ${file}\n`))
      process.exitCode = 1
      return
    }
    if (!isSourcePath(file, boundary)) {
      console.log(chalk.red(
        `\n✗ ${file} está fuera de la frontera source/no-source del proyecto. ` +
        'Declaralo como source_exception o sacalo del commit.\n'
      ))
      process.exitCode = 1
      return
    }
  }

  const dirty = []
  for (const file of parsed.paths) {
    const status = await git.raw(['status', '--porcelain', '--', file]).catch(() => '')
    if (!String(status).trim()) {
      console.log(chalk.yellow(`  ○ Sin cambios para ${file}`))
      continue
    }
    dirty.push(file)
  }
  if (dirty.length === 0) {
    console.log(chalk.yellow('\n  No hay cambios en los archivos indicados; nada para commitear.\n'))
    return
  }
  const message = String(options.message ?? '').trim() ||
    `chore(project): integrar cambios de proyecto en ${baseName}`
  try {
    await git.raw(['add', '--', ...dirty])
    // --only commitea únicamente el contenido actual de estas rutas, sin
    // arrastrar otros archivos staged en el índice.
    await git.raw(['commit', '--only', '-m', message, '--', ...dirty])
  } catch (err) {
    console.log(chalk.red(`\n✗ No se pudo commitear en ${baseName}: ${err.message}\n`))
    process.exitCode = 1
    return
  }
  const sha = (await git.revparse(['--short', 'HEAD']).catch(() => '')).trim()
  console.log(chalk.green(`\n  ✓ Cambios de proyecto integrados en ${baseName} (${sha || 'HEAD'}):`))
  for (const file of dirty) console.log(chalk.gray(`    - ${file}`))
  console.log(chalk.cyan('\n  Ahora podés crear/reanudar el ticket sin que esos archivos entren en su PR.\n'))
}
