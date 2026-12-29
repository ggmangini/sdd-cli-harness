import fsExtra from 'fs-extra'
import { join } from 'path'
import { configV1ToV2 } from './config-v1-to-v2.js'
import { setupPlanV1ToV2 } from './setup-plan-v1-to-v2.js'
import { localConfigForbidden } from './local-config-forbidden.js'
import { envFlatToMulti } from './env-flat-to-multi.js'
import { reuseNewToNewCode } from './reuse-new-to-new-code.js'
import { docContractsSync } from './doc-contracts-sync.js'
import { tcResultContract } from './tc-result-contract.js'
import { graphifyLegacyMetadata } from './graphify-legacy-metadata.js'
import { qaTokenEnvDefault } from './qa-token-env-default.js'
import { qaPhaseReorder } from './qa-phase-reorder.js'

const { ensureDir, pathExists, readFile, writeFile } = fsExtra

export const APPLIED_FILE = '.harness/migrations.json'

// Catálogo de migraciones base (WP0.5). Las de Graphify (M25.3) se agregan en
// WP3; las de matrix/review/ledger en WP5.
const MIGRATIONS = [
  configV1ToV2,
  setupPlanV1ToV2,
  localConfigForbidden,
  envFlatToMulti,
  reuseNewToNewCode,
  docContractsSync,
  tcResultContract,
  graphifyLegacyMetadata,
  qaTokenEnvDefault,
  qaPhaseReorder,
]

export function listMigrations() {
  return [...MIGRATIONS]
}

export function getMigration(id) {
  return MIGRATIONS.find(m => m.id === id) ?? null
}

export async function readAppliedMigrations(cwd = process.cwd()) {
  const file = join(cwd, APPLIED_FILE)
  if (!await pathExists(file)) return []
  try {
    const raw = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
    return Array.isArray(raw?.applied) ? raw.applied.filter(id => typeof id === 'string') : []
  } catch {
    return []
  }
}

export async function markAppliedMigration(cwd, id) {
  const file = join(cwd, APPLIED_FILE)
  const applied = new Set(await readAppliedMigrations(cwd))
  if (applied.has(id)) return
  applied.add(id)
  await ensureDir(join(cwd, '.harness'))
  await writeFile(file, JSON.stringify({ applied: [...applied].sort() }, null, 2) + '\n', 'utf8')
}

// Migraciones detectadas como pendientes (no aplicadas y detect devuelve true).
export async function detectPending(cwd = process.cwd(), config = null) {
  const applied = new Set(await readAppliedMigrations(cwd))
  const pending = []
  for (const m of MIGRATIONS) {
    if (applied.has(m.id)) continue
    if (await m.detect(cwd, config)) pending.push(m.id)
  }
  return pending
}

// Aplica una migración y, si verifica, la marca como aplicada. Idempotente:
// volver a aplicarla no duplica (detect devuelve false una vez migrada).
export async function applyMigration(cwd, id, config = null) {
  const m = getMigration(id)
  if (!m) throw new Error(`Migración desconocida: ${id}`)
  const plan = await m.plan(cwd, config)
  const result = await m.apply(cwd, plan, config)
  const verified = await m.verify(cwd, config)
  if (verified) await markAppliedMigration(cwd, id)
  return { id, plan, result, verified, reversible: m.reversible }
}

// Aplica todas las pendientes. Para en la primera que no verifique.
export async function applyPending(cwd = process.cwd(), config = null) {
  const pending = await detectPending(cwd, config)
  const results = []
  for (const id of pending) {
    const r = await applyMigration(cwd, id, config)
    results.push(r)
    if (!r.verified) break
  }
  return results
}
