import { behavioralCoverage } from '../../src/qa/behavioralCoverage.js'
import { coverageSummary } from '../../src/qa/coverage.js'
import { validateQaMatrix } from '../../src/qa/artifactValidator.js'
import { acceptanceContractIssues } from '../../src/qa/acceptanceContract.js'

const matrix = {
  feature: 'P-1',
  automated_tests: [
    { name: 'AT-GAP', artifact: 'src/a.js', covers: ['R1.1'], basis: 'requirement', type: 'static', check: 'node -e "0"' },
    { name: 'AT-SEC', artifact: 'src/a.js', covers: ['R2.1'], basis: 'security', source: ['policy'], type: 'static', check: 'node -e "1"' },
    { name: 'AT-WAIVED', artifact: 'src/a.js', covers: ['R3.1'], basis: 'requirement', type: 'static', static_reason: 'no se puede ejercitar sin hardware real', check: 'node -e "2"' },
    { name: 'AT-LIVE', artifact: 'src/a.js', covers: ['R4.1'], basis: 'requirement', type: 'live-api', check: 'curl http://localhost/api' },
    { name: 'AT-LEGACY', artifact: 'src/a.js', covers: ['R5.1'], type: 'static', check: 'node -e "3"' },
  ],
  manual_tests: [
    { name: 'MT-MANUAL', artifact: 'UI checkout', covers: ['R6.1'], basis: 'requirement', steps: 'abrir', expected: 'visible' },
  ],
}

const requirements = [
  '# Requirements',
  '- R1.1: THE SYSTEM SHALL uno.',
  '- R2.1: THE SYSTEM SHALL dos.',
  '- R3.1: THE SYSTEM SHALL tres.',
  '- R4.1: THE SYSTEM SHALL cuatro.',
  '- R5.1: THE SYSTEM SHALL cinco.',
  '- R6.1: THE SYSTEM SHALL seis.',
].join('\n')

describe('cobertura conductual', () => {
  test('separa gap, waiver, no conductual, legacy y manual', () => {
    const result = behavioralCoverage(matrix)
    // static con static_reason ya no cubre comportamiento por sí solo
    expect(result.gaps.map(row => row.requirement)).toEqual(['R1.1', 'R3.1', 'R5.1'])
    expect(result.waived.map(row => row.requirement)).toEqual(['R3.1'])
    expect(result.nonBehavioral.map(row => row.requirement)).toEqual(['R2.1'])
    expect(result.legacy.map(row => row.requirement)).toEqual(['R5.1'])
    expect(result.manualOnly.map(row => row.requirement)).toEqual(['R6.1'])
    expect(result.gaps[0].missingReason.map(test => test.name)).toEqual(['AT-GAP'])
  })

  test('coverageSummary expone los grupos conductuales', () => {
    const summary = coverageSummary(matrix)
    expect(summary.behavioralGaps.map(row => row.requirement)).toEqual(['R1.1', 'R3.1', 'R5.1'])
    expect(summary.waived.map(row => row.requirement)).toEqual(['R3.1'])
    expect(summary.nonBehavioral.map(row => row.requirement)).toEqual(['R2.1'])
    expect(summary.legacy.map(row => row.requirement)).toEqual(['R5.1'])
  })

  test('strict bloquea el gap conductual estático', () => {
    const errors = validateQaMatrix(matrix, { requirements, contractMode: 'strict' })
    expect(errors.join(' ')).toContain('R1.1')
    expect(errors.join(' ')).toContain('static')
  })

  test('strict no bloquea seguridad/invariante; static_reason no cubre comportamiento', () => {
    const safe = {
      feature: 'P-1',
      automated_tests: [
        {
          name: 'AT-SEC', artifact: 'src/a.js', covers: ['R2.1'], basis: 'security',
          source: ['policy'], type: 'static', check: 'node -e "1"',
          result: 'No hay hallazgos críticos', result_kind: 'security',
          result_threshold: '0 critical/high',
        },
        {
          name: 'AT-LIVE', artifact: 'src/a.js', covers: ['R3.1'], basis: 'requirement',
          type: 'live-api', check: 'curl http://localhost/api',
          result: 'El API reporta el estado esperado', result_kind: 'state',
        },
      ],
      manual_tests: [],
    }
    const safeErrors = validateQaMatrix(safe, { requirements: '- R2.1: THE SYSTEM SHALL dos.\n- R3.1: THE SYSTEM SHALL tres.', contractMode: 'strict' })
    expect(safeErrors).toEqual([])

    const staticOnly = {
      feature: 'P-1',
      automated_tests: [{
        name: 'AT-WAIVED', artifact: 'src/a.js', covers: ['R3.1'], basis: 'requirement',
        type: 'static', static_reason: 'no se puede ejercitar sin hardware real',
        check: 'node -e "2"',
        result: 'El hardware reporta el estado esperado', result_kind: 'state',
      }],
      manual_tests: [],
    }
    const errors = validateQaMatrix(staticOnly, { requirements: '- R3.1: THE SYSTEM SHALL tres.', contractMode: 'strict' })
    expect(errors.join(' ')).toContain('R3.1')
    expect(errors.join(' ')).toContain('static')
  })

  test('strict exige basis y static_reason con contenido', () => {
    expect(acceptanceContractIssues({ name: 'AT-X', type: 'static' }, 'AT-X', { contractMode: 'strict' }))
      .toContainEqual(expect.stringContaining('basis'))
    expect(acceptanceContractIssues({
      name: 'AT-X', basis: 'requirement', covers: ['R1.1'], type: 'static', static_reason: 'n/a',
    }, 'AT-X', { contractMode: 'strict' })).toContainEqual(expect.stringContaining('static_reason'))
  })
})
