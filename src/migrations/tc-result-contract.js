import fsExtra from 'fs-extra'
import { join } from 'path'
import { readRawJson, writeRawJson, backupFile } from './base.js'

const { readdir, pathExists } = fsExtra

async function matrixFiles(cwd) {
  const out = []
  const tickets = await readdir(join(cwd, 'progress'), { withFileTypes: true }).catch(() => [])
  for (const entry of tickets) {
    if (!entry.isDirectory()) continue
    const rel = `progress/${entry.name}/qa_matrix.json`
    if (await pathExists(join(cwd, rel))) out.push(rel)
  }
  return out
}

function hasValue(value) {
  return Array.isArray(value)
    ? value.length > 0
    : Boolean(String(value ?? '').trim())
}

function deriveResult(test, { manual = false } = {}) {
  const expected = test?.expected
  if (typeof expected === 'string' && expected.trim()) return expected.trim()
  if (typeof test?.description === 'string' && test.description.trim()) return test.description.trim()
  return `${String(test?.name ?? 'test')} (legacy: resultado no declarado)`
}

function deriveKind(test, { manual = false } = {}) {
  if (manual) return 'manual'
  const type = String(test?.type ?? '').trim()
  if (test?.mutates === true || test?.requires_clean === true || hasValue(test?.cleanup)) return 'state'
  if (['live-db', 'live-api', 'live-ui'].includes(type)) return 'behavior'
  return 'behavior'
}

function checkKind(entry) {
  if (!entry || typeof entry !== 'object') return null
  if (entry.kind) return entry.kind
  if (entry.read_only === true) return 'verify'
  if (entry.mutates === true || entry.requires_clean === true || hasValue(entry.cleanup)) return 'action'
  return 'verify'
}

function migrateTest(test, { manual = false } = {}) {
  const next = { ...test }
  let changed = false
  if (!String(next.result ?? '').trim()) {
    next.result = deriveResult(test, { manual })
    changed = true
  }
  if (!String(next.result_kind ?? '').trim()) {
    next.result_kind = deriveKind(test, { manual })
    changed = true
  }
  if (manual) return { test: next, changed }

  const expectedObject = typeof test?.expected === 'object' && test.expected
    ? test.expected
    : null
  if (Array.isArray(next.checks)) {
    next.checks = next.checks.map(entry => {
      if (typeof entry === 'string') {
        changed = true
        return {
          command: entry,
          kind: 'action',
          ...(expectedObject ? { expected: expectedObject } : {}),
        }
      }
      if (!entry || typeof entry !== 'object') return entry
      const kind = checkKind(entry)
      if (entry.kind === kind && (entry.expected || !expectedObject)) return entry
      changed = true
      return {
        ...entry,
        kind,
        ...(expectedObject && !entry.expected ? { expected: expectedObject } : {}),
      }
    })
  }
  return { test: next, changed }
}

function migrateMatrix(matrix) {
  let changed = false
  const next = { ...matrix }
  if (Array.isArray(matrix?.automated_tests)) {
    next.automated_tests = matrix.automated_tests.map(test => {
      const result = migrateTest(test, { manual: false })
      if (result.changed) changed = true
      return result.test
    })
  }
  if (Array.isArray(matrix?.manual_tests)) {
    next.manual_tests = matrix.manual_tests.map(test => {
      const result = migrateTest(test, { manual: true })
      if (result.changed) changed = true
      return result.test
    })
  }
  return { matrix: next, changed }
}

export const tcResultContract = {
  id: 'tc-result-contract',
  reversible: true,

  async detect(cwd) {
    for (const rel of await matrixFiles(cwd)) {
      const matrix = await readRawJson(cwd, rel)
      if (migrateMatrix(matrix).changed) return true
    }
    return false
  },

  async plan(cwd) {
    const files = []
    for (const rel of await matrixFiles(cwd)) {
      const matrix = await readRawJson(cwd, rel)
      if (migrateMatrix(matrix).changed) files.push(rel)
    }
    return {
      actions: [`derivar result/result_kind/checks.kind en ${files.length} qa_matrix.json`],
      warnings: [
        'La migración deriva resultados legacy; no inventa un resultado semántico perfecto.',
      ],
      files,
    }
  },

  async apply(cwd) {
    const backups = []
    let migrated = 0
    for (const rel of await matrixFiles(cwd)) {
      const matrix = await readRawJson(cwd, rel)
      const result = migrateMatrix(matrix)
      if (!result.changed) continue
      backups.push(await backupFile(cwd, rel))
      await writeRawJson(cwd, rel, result.matrix)
      migrated++
    }
    return { applied: migrated > 0, migrated, backups, backup: backups[0] ?? null }
  },

  async verify(cwd) {
    for (const rel of await matrixFiles(cwd)) {
      const matrix = await readRawJson(cwd, rel)
      if (migrateMatrix(matrix).changed) return false
    }
    return true
  },
}
