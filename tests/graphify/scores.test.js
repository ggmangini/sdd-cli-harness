import { scoreFromDistance, calibrateMinSimilarity } from '../../src/graphify/scores.js'

describe('scores (M26.4)', () => {
  test('score = 1/(1+distancia); sin distancia → null', () => {
    expect(scoreFromDistance(0)).toBe(1)
    expect(scoreFromDistance(1)).toBe(0.5)
    expect(scoreFromDistance(null)).toBeNull()
    expect(scoreFromDistance('x')).toBeNull()
  })

  test('calibración: <50 muestras → fallback', () => {
    const r = calibrateMinSimilarity(Array.from({ length: 10 }, () => 0.3))
    expect(r).toMatchObject({ source: 'fallback', min_similarity: 0.15 })
  })

  test('calibración: >70% < 0.20 → baja a 0.10', () => {
    const scores = Array.from({ length: 60 }, () => 0.1)
    expect(calibrateMinSimilarity(scores)).toMatchObject({ min_similarity: 0.10, source: 'calibrated' })
  })

  test('calibración: >50% > 0.50 → sube a 0.20', () => {
    const scores = Array.from({ length: 60 }, () => 0.8)
    expect(calibrateMinSimilarity(scores)).toMatchObject({ min_similarity: 0.20, source: 'calibrated' })
  })

  test('clamp 0.10–0.30', () => {
    const scores = Array.from({ length: 60 }, () => 0.8)
    const r = calibrateMinSimilarity(scores, { current: 0.9 })
    expect(r.min_similarity).toBeLessThanOrEqual(0.30)
    expect(r.min_similarity).toBeGreaterThanOrEqual(0.10)
  })
})
