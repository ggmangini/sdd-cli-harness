import fsExtra from 'fs-extra'
import { join } from 'path'
import { spawnSync } from 'child_process'
import { qaRunner } from '../qa/testCommand.js'

const { pathExists, readFile } = fsExtra

// ─── Manifiesto del proyecto (HC-21) ────────────────────────────────────────
// Un proyecto no puede tener dos lockfiles incompatibles, y todo script que el
// harness/scaffold invoca debe existir en la versión instalada del manifiesto.

export const LOCKFILES = {
  'package-lock.json': 'npm',
  'npm-shrinkwrap.json': 'npm',
  'yarn.lock': 'yarn',
  'pnpm-lock.yaml': 'pnpm',
}

function npmScriptFromCommand(command) {
  const text = String(command ?? '').trim()
  if (!text) return null
  const run = text.match(/\bnpm\s+run\s+([^\s;&|]+)/i)
  if (run) return run[1]
  if (/^npm\s+test\b/i.test(text)) return 'test'
  if (/^npm\s+start\b/i.test(text)) return 'start'
  return null
}

export function referencedScripts(config = {}) {
  const commands = []
  const runnerCommand = qaRunner(config).command
  if (runnerCommand) commands.push(runnerCommand)
  for (const target of config?.deploy?.targets ?? []) {
    for (const key of ['build_command', 'compose_cmd', 'restart_cmd']) {
      if (target?.[key]) commands.push(target[key])
    }
  }
  const scripts = new Map()
  for (const command of commands) {
    const script = npmScriptFromCommand(command)
    if (script) scripts.set(script, command)
  }
  return scripts
}

// A-12: paquetes que los checks invocan con `npx`. Si el paquete está
// declarado en package.json pero no instalado localmente, npx puede resolver
// una versión global distinta en silencio.
export function npxPackagesFromText(text) {
  const found = []
  const re = /\bnpx(?:\.cmd)?\s+(?:--yes\s+|-y\s+|--no-install\s+|--package[= ]\S+\s+)*(@?[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)?)/gi
  let match
  while ((match = re.exec(String(text ?? ''))) !== null) {
    const name = match[1]
    if (!name || name.startsWith('-')) continue
    found.push(name)
  }
  return found
}

export function npxPackagesFromQaMatrix(qaMatrix = {}) {
  const commands = []
  const tests = [...(qaMatrix?.automated_tests ?? []), ...(qaMatrix?.manual_tests ?? [])]
  for (const test of tests) {
    if (test?.check) commands.push(test.check)
    for (const entry of test?.checks ?? []) {
      commands.push(typeof entry === 'string' ? entry : entry?.command ?? entry?.check)
    }
    const pre = test?.precondition
    commands.push(typeof pre === 'string' ? pre : pre?.command)
    const cleanups = typeof test?.cleanup === 'string' ? [test.cleanup] : (test?.cleanup ?? [])
    commands.push(...cleanups)
  }
  return [...new Set(commands.flatMap(command => npxPackagesFromText(command)).filter(Boolean))]
}

function detectPathBinaryVersion(cwd, packageName) {
  const candidates = [
    String(packageName).split('/').pop(),
    String(packageName),
  ].filter(Boolean)
  for (const bin of [...new Set(candidates)]) {
    const res = spawnSync(bin, ['--version'], {
      cwd,
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
      shell: false,
    })
    if (res.error?.code === 'ENOENT') continue
    if (res.error) continue
    const text = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim()
    const version = text.split('\n').map(s => s.trim()).find(Boolean)
    if (version) return version.slice(0, 80)
  }
  return null
}

export async function validateToolVersions(cwd = process.cwd(), packages = []) {
  const warnings = []
  const tools = []
  let pkg = null
  try {
    pkg = JSON.parse((await readFile(join(cwd, 'package.json'), 'utf8')).replace(/^\uFEFF/, ''))
  } catch {
    return { ok: true, warnings, tools }
  }
  const declared = {
    ...(pkg.dependencies && typeof pkg.dependencies === 'object' ? pkg.dependencies : {}),
    ...(pkg.devDependencies && typeof pkg.devDependencies === 'object' ? pkg.devDependencies : {}),
  }
  for (const name of [...new Set(packages ?? [])]) {
    const expected = declared[name]
    if (!expected) continue
    const localFile = join(cwd, 'node_modules', ...String(name).split('/'), 'package.json')
    if (!await pathExists(localFile)) {
      const found = detectPathBinaryVersion(cwd, name)
      warnings.push(
        `"${name}" está declarado como ${expected}, pero no está instalado en node_modules; ` +
        `npx puede resolver otra versión. ` +
        (found ? `En PATH se encontró: ${found}.` : 'No se encontró una versión en PATH.')
      )
      tools.push({ name, expected, installed: null, found })
      continue
    }
    let installed = null
    try {
      installed = JSON.parse((await readFile(localFile, 'utf8')).replace(/^\uFEFF/, '')).version ?? null
    } catch { /* paquete ilegible: se reporta abajo */ }
    tools.push({ name, expected, installed })
    const exact = String(expected).replace(/^[=v]/, '')
    if (installed && /^\d+\.\d+\.\d+(?:[-+].*)?$/.test(exact) && installed !== exact) {
      warnings.push(`"${name}" está declarado como ${expected}, pero la versión instalada es ${installed}.`)
    }
  }
  return { ok: warnings.length === 0, warnings, tools }
}

export async function validateProjectManifest(cwd = process.cwd(), config = {}) {
  const errors = []
  const warnings = []
  const lockfiles = []
  for (const file of Object.keys(LOCKFILES)) {
    if (await pathExists(join(cwd, file))) lockfiles.push(file)
  }
  if (lockfiles.length > 1) {
    errors.push(
      `lockfiles incompatibles: ${lockfiles.join(', ')}. ` +
      `Conserva uno solo (${[...new Set(lockfiles.map(f => LOCKFILES[f]))].join(' / ')}) y elimina el resto.`
    )
  }

  let pkg = null
  if (await pathExists(join(cwd, 'package.json'))) {
    try {
      pkg = JSON.parse((await readFile(join(cwd, 'package.json'), 'utf8')).replace(/^\uFEFF/, ''))
    } catch (err) {
      errors.push(`package.json ilegible: ${err.message}`)
    }
  } else if (lockfiles.length > 0) {
    errors.push(`hay lockfile (${lockfiles.join(', ')}) pero falta package.json`)
  }

  if (pkg) {
    const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {}
    for (const [script, command] of referencedScripts(config)) {
      if (!String(scripts[script] ?? '').trim()) {
        errors.push(
          `el comando "${command}" usa el script "${script}", pero package.json no lo declara. ` +
          `Agrégalo o corrige qa.test_command/deploy en harness.config.json.`
        )
      }
    }
    const manager = String(pkg.packageManager ?? '').split('@')[0].trim()
    if (manager && lockfiles.length === 1) {
      const expected = LOCKFILES[lockfiles[0]]
      if (manager !== expected) {
        warnings.push(`packageManager="${manager}" no coincide con el lockfile ${lockfiles[0]} (${expected}).`)
      }
    }
  }

  return { ok: errors.length === 0, errors, warnings, lockfiles }
}
