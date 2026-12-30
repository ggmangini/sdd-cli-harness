import {
  normalizeFinding,
  normalizeFindings,
  blockingFindings,
  riskFindings,
  formatFinding,
  limitations,
} from '../../src/qa/reviewFindings.js'

describe('review findings severity', () => {
  test('string legacy se trata como blocking', () => {
    expect(normalizeFinding('roto')).toMatchObject({ severity: 'blocking', description: 'roto' })
    expect(formatFinding('roto')).toContain('[blocking]')
  })

  test('separa blocking y risk', () => {
    const review = {
      findings: [
        { severity: 'blocking', description: 'falta R1' },
        { severity: 'risk', description: 'deuda menor' },
        'legacy',
      ],
    }
    expect(blockingFindings(review)).toHaveLength(2)
    expect(riskFindings(review)).toHaveLength(1)
    expect(normalizeFindings(review).map(f => f.severity)).toEqual(['blocking', 'risk', 'blocking'])
  })

  test('formatFinding incluye id/requirement', () => {
    expect(formatFinding({
      id: 'F-1', severity: 'blocking', description: 'x', requirement: 'R2.4',
    })).toBe('[blocking] F-1 x (R2.4)')
  })

  test('un límite de proceso no bloquea el veredicto del producto', () => {
    const review = {
      findings: [
        { severity: 'blocking', object: 'product', impact: 'blocks_verdict', description: 'falta R1' },
        { severity: 'blocking', object: 'process', description: 'no puedo ejecutar comandos' },
      ],
      limitations: [{ description: 'no leo el diff del árbol', impact: 'conditions_interpretation' }],
    }
    expect(blockingFindings(review)).toHaveLength(1)
    expect(blockingFindings(review)[0].description).toBe('falta R1')
    expect(limitations(review)[0].impact).toBe('conditions_interpretation')
    expect(formatFinding(review.findings[1])).toContain('{process}')
  })

  test('un process finding puede bloquear si declara impacto explícito', () => {
    const review = {
      findings: [{
        severity: 'blocking', object: 'process',
        impact: 'blocks_verdict', description: 'no puedo revisar sin diff',
      }],
    }
    expect(blockingFindings(review)).toHaveLength(1)
  })

  test('PR-10: finding object=docs se conserva normalizado y no bloquea producto por defecto', () => {
    const finding = normalizeFinding({
      severity: 'blocking', object: 'docs', description: 'falta actualizar runbook', evidence: 'docs/runbook.md',
    })
    expect(finding.object).toBe('docs')
    expect(finding.impact).toBe('conditions_interpretation')
    expect(formatFinding(finding)).toContain('{docs}')
    expect(blockingFindings({ findings: [finding] })).toHaveLength(0)
  })
})
