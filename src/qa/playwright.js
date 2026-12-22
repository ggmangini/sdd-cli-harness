import { spawn } from 'child_process'
import fsExtra from 'fs-extra'
const { pathExists } = fsExtra
import { join, resolve, relative, sep, isAbsolute } from 'path'
import chalk from 'chalk'
import { registerChild, unregisterChild } from '../utils/process.js'

export async function runPlaywrightTests(featureId, options = {}, cwd = process.cwd()) {
  const { headless = true, grep = null } = options
  const testDir = join(cwd, 'progress', featureId, 'playwright')

  if (!await pathExists(testDir)) {
    return { skipped: true, reason: 'No hay tests Playwright para este feature' }
  }

  return new Promise((resolvePromise) => {
    const args = buildPlaywrightArgs(testDir, headless, cwd, grep)

    // shell:true: en Windows npx es un .cmd y sin shell siempre ENOENT
    // (igual que src/qa/shell.js). El filtro va entrecomillado.
    const proc = spawn('npx', args, {
      cwd,
      stdio: ['inherit', 'pipe', 'pipe'],
      shell: true,
      detached: process.platform !== 'win32',
    })
    registerChild(proc, { kind: 'playwright', featureId })
    proc.on('error', (err) => {
      unregisterChild(proc)
      resolvePromise({ passed: 0, failed: 1, tests: [], exitCode: 127, error: `npx no disponible: ${err.message}` })
    })
    let stdout = ''
    proc.stdout.on('data', d => { stdout += d; process.stdout.write(d) })
    proc.stderr.on('data', d => process.stderr.write(d))

    proc.on('close', (code) => {
      unregisterChild(proc)
      const exitCode = code ?? 1
      const results = parsePlaywrightOutput(stdout, exitCode)

      if (exitCode !== 0) {
        console.log(chalk.yellow('\n  Abriendo reporte visual...'))
        // Fire-and-forget: sin handler el ENOENT crashea el proceso
        const rep = spawn('npx', ['playwright', 'show-report'], {
          cwd, detached: true, stdio: 'ignore', shell: true,
        })
        rep.on('error', () => {})
        rep.unref()
        console.log(chalk.gray('  Reporte en http://localhost:9323\n'))
      }

      resolvePromise({ ...results, exitCode, skipped: false })
    })
  })
}

// Filtro puro y testeable. Playwright interpreta los argumentos posicionales
// como regex contra la ruta del archivo: una ruta absoluta de Windows con
// backslashes no matchea ("No tests found"). Se usa una ruta relativa POSIX
// y se escapan los metacaracteres para que el filtro sea literal.
export function buildPlaywrightFilter(testDir, cwd = process.cwd()) {
  const absolute = resolve(cwd, testDir)
  const rel = relative(cwd, absolute)
  const outside = !rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)
  const raw = outside ? (rel ? absolute : '.') : rel
  const posix = raw.split(sep).join('/')
  return posix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Args puros y testeables: el filtro va entrecomillado porque con shell:true
// los args se concatenan (rutas con espacios se romperían sin comillas).
// `playwright test` es headless por defecto; `--headless` no es una opción
// aceptada (1.65 responde "unknown option"). Solo `--headed` cambia el modo.
export function buildPlaywrightGrep(names = []) {
  return names
    .map(name => String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\|/g, '\\|'))
    .join('|')
}

export function buildPlaywrightArgs(testDir, headless = true, cwd = process.cwd(), grep = null) {
  const filter = buildPlaywrightFilter(testDir, cwd)
  const args = ['playwright', 'test', `"${filter}"`, '--reporter=json']
  if (!headless) args.push('--headed')
  if (grep) args.push('-g', `"${grep}"`)
  return args
}

function flattenSpecs(suites = []) {
  const specs = []
  for (const suite of suites ?? []) {
    specs.push(...(suite.specs ?? []))
    specs.push(...flattenSpecs(suite.suites ?? []))
  }
  return specs
}

export function parsePlaywrightOutput(output, exitCode = 0) {
  try {
    const json = JSON.parse(output)
    const specs = flattenSpecs(json.suites)
    const errors = Array.isArray(json.errors) ? json.errors : []
    const failedSpecs = specs.filter(s => !s.ok)

    // Un JSON válido con errors, exitCode ≠ 0 o cero specs no es un run verde.
    // Si no hubo specs fallidos, se cuenta un fallo centinela para que el
    // retry loop no lo confunda con un pase.
    const failedRun = exitCode !== 0 || errors.length > 0 || specs.length === 0
    const failed = failedSpecs.length + (failedRun && failedSpecs.length === 0 ? 1 : 0)
    const errorText = errors
      .map(e => typeof e === 'string' ? e : e?.message)
      .filter(Boolean)
      .join('; ')
    const reason = errorText ||
      (specs.length === 0
        ? 'Playwright no encontró tests para el filtro'
        : errors.length > 0
          ? 'Playwright reportó errores'
          : `Playwright terminó con código ${exitCode}`)

    return {
      passed: specs.length - failedSpecs.length,
      failed,
      tests: specs.map(s => ({ name: s.title, status: s.ok ? 'passed' : 'failed' })),
      ...(failedRun ? { error: reason } : {}),
    }
  } catch {
    // Antes: failed:0 → el retry loop lo contaba como PASS aunque el proceso
    // hubiera fallado. Si exitCode !== 0, es un fallo real.
    return { passed: 0, failed: exitCode !== 0 ? 1 : 0, tests: [], parseError: true }
  }
}
