import fsExtra from 'fs-extra'
import { join } from 'path'
import { readCiChecks } from '../qa/ciAdapter.js'
import { mapQualityChecks, classifyQualityCommand } from '../qa/qualityChecks.js'
import { detectProjectDocs as discoverDocContracts } from '../scaffold/docDiscovery.js'

const { pathExists, readFile } = fsExtra

const COMPOSE_NAMES = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml']
const ENV_EXAMPLE_NAMES = ['.env.example', '.env.sample', '.env.template']

async function presentFiles(cwd, names) {
  const out = []
  for (const name of names) {
    if (await pathExists(join(cwd, name))) out.push(name)
  }
  return out
}

async function readText(cwd, name) {
  return readFile(join(cwd, name), 'utf8').catch(() => '')
}

// ─── Detectores puros (testeables) ──────────────────────────────────────────

export function detectDatabaseFromCompose(text) {
  const images = [...String(text ?? '').matchAll(/^\s*image:\s*['"]?([^\s'"]+)/gim)].map(m => m[1].toLowerCase())
  for (const img of images) {
    if (/postgres/.test(img)) return 'postgres'
    if (/mariadb/.test(img)) return 'mariadb'
    if (/mysql/.test(img)) return 'mysql'
    if (/redis/.test(img)) return 'redis'
    if (/sqlite/.test(img)) return 'sqlite'
  }
  return null
}

export function detectDatabasesFromCompose(text) {
  const found = new Set()
  for (const m of String(text ?? '').matchAll(/^\s*image:\s*['"]?([^\s'"]+)/gim)) {
    const img = m[1].toLowerCase()
    if (/postgres/.test(img)) found.add('postgres')
    else if (/mariadb/.test(img)) found.add('mariadb')
    else if (/mysql/.test(img)) found.add('mysql')
    else if (/redis/.test(img)) found.add('redis')
    else if (/sqlite/.test(img)) found.add('sqlite')
  }
  return [...found]
}

export function detectServiceFromCompose(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  let inServices = false
  for (const line of lines) {
    if (/^\s*services:\s*$/.test(line)) { inServices = true; continue }
    if (!inServices) continue
    const m = /^\s+([A-Za-z0-9_.-]+):\s*$/.exec(line)
    if (m) return m[1]
    if (/^\S/.test(line)) break
  }
  return null
}

export function detectTokenEnvFromEnvExample(text) {
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=/.exec(line)
    if (m && /(TOKEN|API_KEY|SECRET)/.test(m[1])) return m[1]
  }
  return null
}

export function detectApiUrlFromEnvExample(text) {
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(\S+)/.exec(line)
    if (!m) continue
    if (/(_URL|API_URL)$/.test(m[1]) && /^https?:\/\//i.test(m[2])) return m[2]
  }
  return null
}

// ─── Integradores (leen disco) ──────────────────────────────────────────────

// Docs propios: descubre docs/** y devuelve solo contratos faltantes. No pisa
// los declarados ni asigna readers globales por su cuenta.
export async function detectProjectDocs(cwd = process.cwd(), project = {}) {
  return discoverDocContracts(cwd, {
    existing: project?.doc_contracts ?? {},
    contextDocsByRole: project?.context_docs_by_role ?? {},
    docMaintenance: project?.doc_maintenance ?? {},
  })
}

// Detecta entorno QA desde compose/.env.example. `single` = aplicable;
// `multiple` = candidatos en conflicto (no se aplica); `none` = sin señal.
export async function detectQaEnvironment(cwd = process.cwd()) {
  const composeFiles = await presentFiles(cwd, COMPOSE_NAMES)
  const envFiles = await presentFiles(cwd, ENV_EXAMPLE_NAMES)
  const values = {}
  const sources = new Set()

  if (composeFiles.length > 1) {
    return { status: 'multiple', values: {}, source: composeFiles.join(', '), candidates: composeFiles }
  }
  if (composeFiles.length === 1) {
    const text = await readText(cwd, composeFiles[0])
    const databases = detectDatabasesFromCompose(text)
    if (databases.length > 1) {
      return { status: 'multiple', values: {}, source: composeFiles[0], candidates: databases }
    }
    if (databases.length === 1) { values.database = databases[0]; sources.add(composeFiles[0]) }
    const service = detectServiceFromCompose(text)
    if (service) { values.service = service; values.container = service; sources.add(composeFiles[0]) }
  }
  if (envFiles.length >= 1) {
    const text = await readText(cwd, envFiles[0])
    const token = detectTokenEnvFromEnvExample(text)
    if (token) { values.token_env = token; sources.add(envFiles[0]) }
    const url = detectApiUrlFromEnvExample(text)
    if (url) { values.api_url = url; sources.add(envFiles[0]) }
  }

  const count = Object.keys(values).length
  return {
    status: count === 0 ? 'none' : 'single',
    values,
    source: [...sources].join(', ') || null,
    candidates: [],
  }
}

// Detecta quality: primero CI (blocking=required), si no scripts locales (advisory).
export async function detectQuality(cwd = process.cwd(), config = {}) {
  const ci = await readCiChecks({ cwd }).catch(() => ({ status: 'unavailable', checks: [] }))
  const mapped = mapQualityChecks({ ciChecks: ci.checks, config })
  if (mapped.length > 0) {
    return { checks: mapped, source: `ci:${ci.status}` }
  }
  let pkg = null
  try {
    pkg = JSON.parse((await readText(cwd, 'package.json')).replace(/^\uFEFF/, ''))
  } catch { /* sin package.json */ }
  const checks = []
  for (const [name, body] of Object.entries(pkg?.scripts ?? {})) {
    const cls = classifyQualityCommand(body)
    if (!cls) continue
    checks.push({
      name: cls.name,
      command: `npm run ${name}`,
      blocking: false,
      scope: cls.scope,
      phase: cls.phase,
      threshold: null,
      source: `package.json#scripts.${name}`,
    })
  }
  return { checks, source: checks.length > 0 ? 'package.json' : 'none' }
}

export function detectRunnerSelect(chosen) {
  const select = chosen?.select ?? null
  if (!select || (!select.by_name && !select.by_file)) return null
  return { by_name: select.by_name ?? null, by_file: select.by_file ?? null }
}

const COVERAGE_CANDIDATES = [
  { file: 'coverage/lcov.info', format: 'lcov' },
  { file: 'coverage/cobertura-coverage.xml', format: 'cobertura' },
  { file: 'cobertura.xml', format: 'cobertura' },
  { file: 'target/site/jacoco/jacoco.xml', format: 'jacoco' },
  { file: 'coverage/coverage-summary.json', format: 'json-summary' },
]

export async function detectCoverageFile(cwd = process.cwd()) {
  for (const candidate of COVERAGE_CANDIDATES) {
    if (await pathExists(join(cwd, candidate.file))) return candidate
  }
  return null
}
