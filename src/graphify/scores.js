import fsExtra from 'fs-extra'
import { join } from 'path'

const { ensureDir, pathExists, readFile, appendFile } = fsExtra

export const SCORES_FILE = '.harness/graphify/scores.jsonl'

// score = 1/(1+distancia); sin distancia → null (M26.4).
export function scoreFromDistance(distance) {
  if (distance === null || distance === undefined || distance === '') return null
  const d = Number(distance)
  if (!Number.isFinite(d) || d < 0) return null
  return 1 / (1 + d)
}

// Calibración de min_similarity (M26.4). Solo con ≥50 muestras; clamp 0.10–0.30.
export function calibrateMinSimilarity(scores, { current = 0.15 } = {}) {
  const values = (scores ?? []).map(Number).filter(n => Number.isFinite(n))
  if (values.length < 50) {
    return { min_similarity: current, source: 'fallback', sample: values.length }
  }
  const below20 = values.filter(v => v < 0.20).length / values.length
  const above50 = values.filter(v => v > 0.50).length / values.length
  let next = current
  if (below20 > 0.70) next = 0.10
  else if (above50 > 0.50) next = 0.20
  next = Math.min(0.30, Math.max(0.10, next))
  return { min_similarity: next, source: 'calibrated', sample: values.length, below20, above50 }
}

// Registra una consulta (sin texto de query, M26.4).
export async function appendScore(cwd, { level = null, queryHash = null, score = null, distance = null } = {}) {
  const entry = {
    at: new Date().toISOString(),
    level,
    query_hash: queryHash,
    score: Number.isFinite(Number(score)) ? Number(score) : null,
    distance: Number.isFinite(Number(distance)) ? Number(distance) : null,
  }
  await ensureDir(join(cwd, '.harness', 'graphify'))
  await appendFile(join(cwd, SCORES_FILE), JSON.stringify(entry) + '\n', 'utf8')
  return entry
}

export async function readScores(cwd = process.cwd()) {
  const file = join(cwd, SCORES_FILE)
  if (!await pathExists(file)) return []
  const raw = await readFile(file, 'utf8').catch(() => '')
  return raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
    try { return JSON.parse(line) } catch { return null }
  }).filter(Boolean)
}

export async function calibrateFromFile(cwd = process.cwd(), options = {}) {
  const scores = (await readScores(cwd)).map(e => e.score).filter(v => Number.isFinite(Number(v)))
  return calibrateMinSimilarity(scores, options)
}
