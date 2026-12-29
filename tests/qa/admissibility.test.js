import { validateQaMatrix, implementationInspectionIssue, admissibilityIssues } from '../../src/qa/artifactValidator.js'

const requirements = '# Requirements\n\n## R1\n\n- R1.1: THE SYSTEM SHALL crear un registro.\n'

const usableCheck = 'node -e "process.exit(require(\'fs\').existsSync(\'src/a.js\') ? 0 : 1)"'

function baseTest(extra = {}) {
  return {
    name: 'AT-1',
    artifact: 'src/a.js',
    covers: ['R1.1'],
    basis: 'requirement',
    type: 'live-api',
    description: 'crea un registro observable',
    steps: 'POST /registros',
    expected: '201 y registro persistido',
    result: 'El registro queda persistido con el id devuelto',
    result_kind: 'state',
    checks: [{ kind: 'verify', command: usableCheck, read_only: true }],
    ...extra,
  }
}

describe('§4.5 criterio de admisibilidad (post_impl_matrix)', () => {
  test('covers es obligatorio y debe apuntar a un R existente', () => {
    const missing = validateQaMatrix({
      automated_tests: [baseTest({ covers: [] })],
      manual_tests: [],
    }, { requirements, postImplMatrix: true })
    expect(missing.join(' ')).toContain('covers')
    expect(missing.join(' ')).toContain('§4.5')

    const unknown = validateQaMatrix({
      automated_tests: [baseTest({ covers: ['R9.9'] })],
      manual_tests: [],
    }, { requirements, postImplMatrix: true })
    expect(unknown.join(' ')).toContain('R9.9')
  })

  test('prohíbe regex/grep sobre tokens/comentarios/código', () => {
    expect(implementationInspectionIssue('grep -n "TODO" src/a.js')).toMatch(/grep/)

    const grep = validateQaMatrix({
      automated_tests: [baseTest({
        type: 'static', static_reason: 'verifica el código',
        checks: [{ kind: 'verify', command: 'grep -n "export function" src/a.js', read_only: true }],
      })],
      manual_tests: [],
    }, { requirements, postImplMatrix: true })
    expect(grep.join(' ')).toContain('check prohibido')
    expect(grep.join(' ')).toContain('§4.5')

    const regex = validateQaMatrix({
      automated_tests: [baseTest({
        type: 'static', static_reason: 'verifica comentarios',
        checks: [{ kind: 'verify', command: 'node -e "const s=require(\'fs\').readFileSync(\'src/a.ts\',\'utf8\'); if(/lead/i.test(s)) process.exit(0)"', read_only: true }],
      })],
      manual_tests: [],
    }, { requirements, postImplMatrix: true })
    expect(regex.join(' ')).toContain('check prohibido')
  })

  test('static solo contratos legítimos: comportamiento solo-static queda como gap', () => {
    const errors = validateQaMatrix({
      automated_tests: [baseTest({
        type: 'static',
        static_reason: 'verifica el JSON de configuración con parser',
        checks: [{ kind: 'verify', command: usableCheck, read_only: true }],
      })],
      manual_tests: [],
    }, { requirements, postImplMatrix: true })
    expect(errors.join(' ')).toMatch(/comportamiento y solo tiene checks static/)
  })

  test('umbral medible exige source + measured_at', () => {
    const missing = validateQaMatrix({
      automated_tests: [baseTest({
        result: 'responde en menos de 200 ms',
        result_kind: 'threshold',
        result_threshold: '<= 200ms',
      })],
      manual_tests: [],
    }, { requirements, postImplMatrix: true })
    expect(missing.join(' ')).toContain('source')
    expect(missing.join(' ')).toContain('measured_at')

    const ok = validateQaMatrix({
      automated_tests: [baseTest({
        result: 'responde en menos de 200 ms',
        result_kind: 'threshold',
        result_threshold: '<= 200ms',
        source: ['R1.1', 'docs/architecture.md#DA-001'],
        measured_at: '2026-01-15',
      })],
      manual_tests: [],
    }, { requirements, postImplMatrix: true })
    expect(ok).toEqual([])
  })

  test('un check estático que parsea un manifiesto JSON sí es admisible', () => {
    const errors = validateQaMatrix({
      automated_tests: [baseTest({
        type: 'static',
        static_reason: 'valida el contrato JSON de manifiesto con parser',
        checks: [{ kind: 'verify', command: usableCheck, read_only: true }],
      })],
      manual_tests: [],
    }, { requirements, postImplMatrix: true, contractMode: 'legacy' })
    // El único error esperado es el de comportamiento solo-static; el check en sí no es prohibido.
    expect(admissibilityIssues({ automated_tests: [baseTest()] }, { requirements })).toEqual([])
    expect(errors.join(' ')).not.toContain('check prohibido')
  })

  test('en modo legacy no se aplica el criterio nuevo', () => {
    const errors = validateQaMatrix({
      automated_tests: [baseTest({
        covers: [],
        type: 'static',
        checks: [{ kind: 'verify', command: 'grep -n "x" src/a.js', read_only: true }],
      })],
      manual_tests: [],
    }, { requirements, postImplMatrix: false })
    expect(errors.join(' ')).not.toContain('check prohibido')
  })
})
