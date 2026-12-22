import fsExtra from 'fs-extra'
import { join } from 'path'
import { qaRunner } from './testCommand.js'
import { resolveProfileField } from '../config/profile.js'

const { pathExists, readdir, readFile } = fsExtra

const MIN = 60 * 1000

// Matriz de ecosistemas (M19.1). `files` = evidencia para detectar; `command`
// por defecto; `result_format`; `timeout_ms` fallback; `select` plantillas.
const ECOSYSTEMS = [
  {
    id: 'go', files: ['go.mod'], command: 'go test ./...', result_format: 'go-json',
    timeout_ms: 10 * MIN, select: { by_name: 'go test -run {name} {files}', by_file: 'go test {files}' },
  },
  {
    id: 'node', files: ['package.json'], command: 'npm test', result_format: 'junit',
    timeout_ms: 10 * MIN, select: null,
  },
  {
    id: 'pytest', files: ['pytest.ini', 'tox.ini', 'pyproject.toml'], command: 'pytest',
    result_format: 'junit', timeout_ms: 10 * MIN,
    select: { by_name: 'pytest -k {name}', by_file: 'pytest {files}' },
  },
  {
    id: 'cargo', files: ['Cargo.toml'], command: 'cargo test', result_format: 'json',
    timeout_ms: 15 * MIN, select: { by_name: 'cargo test {name}', by_file: null },
  },
  {
    id: 'maven', files: ['pom.xml'], command: 'mvn -q test', result_format: 'junit',
    timeout_ms: 20 * MIN, select: { by_name: 'mvn -q test -Dtest={name}', by_file: null },
  },
  {
    id: 'gradle', files: ['build.gradle', 'build.gradle.kts'], command: './gradlew test',
    result_format: 'junit', timeout_ms: 20 * MIN,
    select: { by_name: './gradlew test --tests {name}', by_file: null },
  },
  {
    id: 'dotnet', files: ['.sln', '.csproj'], command: 'dotnet test', result_format: 'trx',
    timeout_ms: 20 * MIN, select: { by_name: 'dotnet test --filter {name}', by_file: null },
  },
  {
    id: 'phpunit', files: ['composer.json', 'phpunit.xml'], command: 'vendor/bin/phpunit',
    result_format: 'junit', timeout_ms: 10 * MIN,
    select: { by_name: 'vendor/bin/phpunit --filter {name}', by_file: null },
  },
  {
    id: 'rspec', files: ['Gemfile', '.rspec'], command: 'bundle exec rspec',
    result_format: 'junit', timeout_ms: 10 * MIN,
    select: { by_name: 'bundle exec rspec -e {name}', by_file: null },
  },
]

async function hasManifest(cwd, file) {
  if (await pathExists(join(cwd, file))) return true
  if (file === '.csproj' || file === '.sln') {
    const entries = await readdir(cwd, { withFileTypes: true }).catch(() => [])
    return entries.some(e => e.isFile() && e.name.endsWith(file))
  }
  return false
}

async function detectEcosystems(cwd) {
  const found = []
  for (const eco of ECOSYSTEMS) {
    for (const file of eco.files) {
      if (await hasManifest(cwd, file)) { found.push(eco); break }
    }
  }
  return found
}

function selectForNode(pkg) {
  const deps = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) }
  if (deps.vitest) return { by_name: 'npx vitest run -t {name}', by_file: 'npx vitest run {files}' }
  if (deps.jest) return { by_name: 'npx jest -t {name}', by_file: 'npx jest --runTestsByPath {files}' }
  if (deps['@playwright/test'] || deps.playwright) {
    return { by_name: 'npx playwright test --grep {name}', by_file: 'npx playwright test {files}' }
  }
  return null
}

// Detección del runner (M19.1). Prioridad: override explícito → CI required
// (si se inyecta `ciChecks`) → script raíz → manifest → ambiguous.
export async function detectRunner({ cwd = process.cwd(), config = {}, ciChecks = null } = {}) {
  let pkg = null
  try {
    pkg = JSON.parse((await readFile(join(cwd, 'package.json'), 'utf8')).replace(/^\uFEFF/, ''))
  } catch { /* sin package.json */ }

  const explicit = qaRunner(config).command
  if (String(explicit ?? '').trim()) {
    const eco = (await detectEcosystems(cwd))[0] ?? null
    // Node: el select real sale de las deps (jest/vitest/playwright), no de la
    // tabla estática (que trae `select: null`).
    const ecoSelect = eco?.id === 'node' ? selectForNode(pkg) : (eco?.select ?? null)
    return {
      status: 'ok',
      candidates: [],
      chosen: {
        command: explicit,
        source: 'harness.config.json',
        result_format: qaRunner(config).result_format ?? eco?.result_format ?? 'junit',
        timeout_ms: qaRunner(config).timeout_ms ?? eco?.timeout_ms ?? null,
        select: qaRunner(config).select ?? ecoSelect ?? null,
      },
    }
  }

  // CI required test (si el adapter de CI lo aporta; WP2).
  const ciRequired = (ciChecks ?? []).find(c => c?.required && c?.command)
  if (ciRequired) {
    return {
      status: 'ok',
      candidates: [],
      chosen: { command: ciRequired.command, source: 'ci', result_format: 'junit', timeout_ms: null, select: null },
    }
  }

  // Script raíz (package.json).
  if (pkg) {
    const scripts = pkg.scripts ?? {}
    if (String(scripts['harness:test'] ?? '').trim()) {
      return { status: 'ok', candidates: [], chosen: { command: 'npm run harness:test', source: 'package.json#scripts.harness:test', result_format: 'junit', timeout_ms: 10 * MIN, select: selectForNode(pkg) } }
    }
    if (String(scripts.test ?? '').trim()) {
      return { status: 'ok', candidates: [], chosen: { command: 'npm run test', source: 'package.json#scripts.test', result_format: 'junit', timeout_ms: 10 * MIN, select: selectForNode(pkg) } }
    }
  }

  // Manifest del ecosistema.
  const ecosystems = await detectEcosystems(cwd)
  if (ecosystems.length === 1) {
    const eco = ecosystems[0]
    let select = eco.select
    let result_format = eco.result_format
    if (eco.id === 'node') select = selectForNode(pkg)
    if (eco.id === 'dotnet') result_format = 'trx'
    return {
      status: 'ok',
      candidates: [],
      chosen: { command: eco.command, source: `manifest:${eco.id}`, result_format, timeout_ms: eco.timeout_ms, select },
    }
  }
  if (ecosystems.length > 1) {
    return {
      status: 'ambiguous',
      candidates: ecosystems.map(e => ({ id: e.id, command: e.command })),
      chosen: null,
    }
  }
  return { status: 'ambiguous', candidates: [], chosen: null }
}

// Resuelve el runner por precedencia de perfil/config (M18.3). Un campo no
// resuelto queda `null`; el consumidor decide (no ejecuta / full / warning).
export function resolveRunner({ config = {}, profile = null, ticket = null, test = null, fallback = {} } = {}) {
  const resolve = (field, fb) => resolveProfileField(field, { test, ticket, config, profile, fallback: fb })
  const command = resolve('qa.runner.command', fallback.command)
  const timeout = resolve('qa.runner.timeout_ms', fallback.timeout_ms)
  const resultFile = resolve('qa.runner.result_file', fallback.result_file)
  const resultFormat = resolve('qa.runner.result_format', fallback.result_format)
  const byName = resolve('qa.runner.select.by_name', fallback.select?.by_name ?? null)
  const byFile = resolve('qa.runner.select.by_file', fallback.select?.by_file ?? null)
  return {
    command: command.value ?? null,
    command_resolved: command.resolved,
    timeout_ms: timeout.value ?? null,
    timeout_source: timeout.source,
    result_file: resultFile.value ?? null,
    result_format: resultFormat.value ?? null,
    select: { by_name: byName.value ?? null, by_file: byFile.value ?? null },
    fields: { command, timeout, resultFile, resultFormat, byName, byFile },
  }
}
