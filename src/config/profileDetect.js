import fsExtra from 'fs-extra'
import { join } from 'path'
import { emptyProfile, getPath } from './profile.js'
import { detectRunner } from '../qa/runnerDetect.js'
import { detectQaEnvironment, detectRunnerSelect, detectCoverageFile } from '../setup/detection.js'

const { readFile } = fsExtra

// Detección inicial de perfil (WP0.6 / sección 1). Solo detecta lo inequívoco;
// lo que no puede detectarse con confianza no se inventa (queda sin entrada y
// el consumidor decide: fallback o `ambiguous`).
//
// Regla: un campo con valor explícito en config NO se duplica en el perfil
// (config gana en `resolveProfileField`).

async function readPackageJson(cwd) {
  try {
    return JSON.parse((await readFile(join(cwd, 'package.json'), 'utf8')).replace(/^\uFEFF/, ''))
  } catch {
    return null
  }
}

function now() {
  return new Date().toISOString()
}

function detected(value, source, { confidence = 'high', evidence = [], expires_at = null } = {}) {
  return {
    value,
    mode: 'detected',
    source,
    confidence,
    detected_at: now(),
    expires_at,
    evidence,
    candidates: [],
  }
}

function ambiguous(source, candidates, { evidence = [] } = {}) {
  return {
    value: null,
    mode: 'ambiguous',
    source,
    confidence: 'low',
    detected_at: now(),
    expires_at: null,
    evidence,
    candidates,
  }
}

function hasExplicit(config, field) {
  const v = getPath(config, field)
  return v !== undefined && v !== null
}

// Detecta el comando de tests desde package.json (prioridad M2.2).
export function detectRunnerCommand(pkg) {
  const scripts = pkg?.scripts ?? {}
  if (String(scripts['harness:test'] ?? '').trim()) {
    return detected('npm run harness:test', 'package.json#scripts.harness:test', {
      evidence: ['package.json'],
    })
  }
  if (String(scripts.test ?? '').trim()) {
    return detected('npm run test', 'package.json#scripts.test', {
      evidence: ['package.json'],
    })
  }
  return ambiguous('no-test-script', [], { evidence: ['package.json'] })
}

// Construye el perfil inicial desde detección. `hashes` = salida de
// loadEffectiveConfig().hashes (shared_sha256/local_sha256).
export async function buildDetectedProfile({ cwd = process.cwd(), config = {}, hashes = {} } = {}) {
  const profile = emptyProfile({
    config_sha256: hashes.shared_sha256 ?? null,
    shared_sha256: hashes.shared_sha256 ?? null,
    local_sha256: hashes.local_sha256 ?? null,
  })
  const pkg = await readPackageJson(cwd)

  if (!hasExplicit(config, 'qa.runner.command')) {
    profile.entries['qa.runner.command'] = detectRunnerCommand(pkg)
  }

  // Select del runner → qa.runner.select.* y espejo en qa.impact.select.*.
  let chosen = null
  try {
    chosen = (await detectRunner({ cwd, config })).chosen
  } catch { chosen = null }
  const select = detectRunnerSelect(chosen)
  if (select) {
    for (const base of ['qa.runner.select', 'qa.impact.select']) {
      if (select.by_name && !hasExplicit(config, `${base}.by_name`)) {
        profile.entries[`${base}.by_name`] = detected(select.by_name, 'runner-capability')
      }
      if (select.by_file && !hasExplicit(config, `${base}.by_file`)) {
        profile.entries[`${base}.by_file`] = detected(select.by_file, 'runner-capability')
      }
    }
  }

  // Entorno QA: `single` se aplica; `multiple` queda ambiguous (no se resuelve).
  const env = await detectQaEnvironment(cwd).catch(() => null)
  if (env?.status === 'single') {
    for (const [key, value] of Object.entries(env.values ?? {})) {
      if (value && !hasExplicit(config, `qa.environment.${key}`)) {
        profile.entries[`qa.environment.${key}`] = detected(value, env.source ?? 'detected')
      }
    }
  } else if (env?.status === 'multiple') {
    profile.entries['qa.environment'] = ambiguous(env.source ?? 'compose', env.candidates ?? [], { evidence: [] })
  }

  // Coverage: mapa source→test (opcional, solo si hay reporte).
  const coverage = await detectCoverageFile(cwd).catch(() => null)
  if (coverage && !hasExplicit(config, 'qa.impact.coverage_file')) {
    profile.entries['qa.impact.coverage_file'] = detected(coverage.file, 'coverage-reporter')
  }

  return profile
}
