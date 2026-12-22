import {
  validateDiscoveryReuse,
  validateDiscoveryNewCode,
  validateDiscoveryPatterns,
  validateReuseAssessment,
} from '../../src/qa/reuseContract.js'

describe('contrato de reutilización', () => {
  test('reference válido exige existing y no duplicar', () => {
    const valid = {
      reuse: [{
        capability: 'moneda',
        mode: 'reference',
        fit: 'exact',
        existing: [{ path: 'src/currency.ts', symbol: 'resolveCurrency' }],
        modifies_existing: false,
        duplicate: false,
      }],
    }
    expect(validateDiscoveryReuse(valid)).toEqual([])
    expect(validateDiscoveryReuse({ reuse: [{ capability: 'x', mode: 'reference' }] }))
      .toContainEqual(expect.stringContaining('requiere al menos un "existing"'))
  })

  test('new_code (decisión negativa) exige capability, why_not_reuse y búsqueda', () => {
    const errors = validateDiscoveryNewCode({ new_code: [{ capability: 'x', why_not_reuse: 'no existe' }] })
    expect(errors.join(' ')).toContain('evidencia de búsqueda')
    expect(validateDiscoveryNewCode({ new_code: [{ capability: 'x', why_not_reuse: 'no existe', searched: ['foo'] }] })).toEqual([])
    // mode=new en reuse[] ya no es reuso.
    expect(validateDiscoveryReuse({ reuse: [{ capability: 'x', mode: 'new' }] }).join(' ')).toContain('new_code')
  })

  test('patterns exige name/source/mode y applied_in (salvo new)', () => {
    expect(validateDiscoveryPatterns({ patterns: [{ name: 'p', source: 'DA-1', mode: 'follow' }] }).join(' ')).toContain('applied_in')
    expect(validateDiscoveryPatterns({ patterns: [{ name: 'p', source: 'DA-1', mode: 'follow', applied_in: ['src/a.ts'] }] })).toEqual([])
    expect(validateDiscoveryPatterns({ patterns: [{ name: 'p', source: 'DA-1', mode: 'new' }] })).toEqual([])
    expect(validateReuseAssessment({}).length).toBe(0)
  })

  test('extract-common exige refactor con call sites y tests', () => {
    const errors = validateDiscoveryReuse({
      reuse: [{
        capability: 'x', mode: 'extract-common', fit: 'partial',
        existing: [{ path: 'src/a.ts', symbol: 'f' }],
        refactor: { from: ['src/a.ts', 'src/b.ts'], to: 'src/common.ts', call_sites: [], tests: [] },
      }],
    })
    expect(errors.join(' ')).toContain('call_sites')
    expect(errors.join(' ')).toContain('tests')
  })

})
