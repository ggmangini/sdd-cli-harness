import {
  acceptanceContractIssues,
  acceptanceContractReport,
  resultContractIssues,
} from '../../src/qa/acceptanceContract.js'

describe('contrato de aceptación de la matriz', () => {
  test('basis=requirement exige covers/source', () => {
    expect(acceptanceContractIssues({ name: 'AT-1', basis: 'requirement' }, 'AT-1'))
      .toContainEqual(expect.stringContaining('covers/source'))
    expect(acceptanceContractIssues({ name: 'AT-1', basis: 'requirement', covers: ['R1.1'] }, 'AT-1'))
      .toEqual([])
  })

  test('static exige static_reason solo cuando la matriz declara basis', () => {
    expect(acceptanceContractIssues({ name: 'AT-1', basis: 'requirement', covers: ['R1.1'], type: 'static' }, 'AT-1'))
      .toContainEqual(expect.stringContaining('static_reason'))
    expect(acceptanceContractIssues({ name: 'AT-1', type: 'static' }, 'AT-1')).toEqual([])
  })

  test('reporte de trazabilidad marca tests sin base', () => {
    const report = acceptanceContractReport({
      automated_tests: [{ name: 'AT-1', type: 'static' }],
    })
    expect(report[0]).toMatchObject({ name: 'AT-1', basis: null, static: true })
  })

  test('strict exige result y result_kind', () => {
    expect(resultContractIssues({ name: 'AT-1' }, 'AT-1', { contractMode: 'strict', automated: true }))
      .toContainEqual(expect.stringContaining('no declara "result"'))
    expect(resultContractIssues({
      name: 'AT-1', result: 'El registro queda persistido', result_kind: 'state',
    }, 'AT-1', { contractMode: 'strict', automated: true })).toEqual([])
  })

  test('legacy no exige result', () => {
    expect(resultContractIssues({ name: 'AT-1' }, 'AT-1', { contractMode: 'legacy', automated: true }))
      .toEqual([])
  })

  test('rechaza resultados genéricos', () => {
    expect(resultContractIssues({
      name: 'AT-1', result: 'exit 0', result_kind: 'state',
    }, 'AT-1', { contractMode: 'strict', automated: true }))
      .toContainEqual(expect.stringContaining('genérico'))
  })

  test('security/coverage exigen result_threshold', () => {
    expect(resultContractIssues({
      name: 'AT-SEC', result: 'No hay hallazgos críticos', result_kind: 'security',
    }, 'AT-SEC', { contractMode: 'strict', automated: true }))
      .toContainEqual(expect.stringContaining('result_threshold'))
    expect(resultContractIssues({
      name: 'AT-SEC', result: 'No hay hallazgos críticos', result_kind: 'security',
      result_threshold: '0 critical/high',
    }, 'AT-SEC', { contractMode: 'strict', automated: true })).toEqual([])
  })

  test('test mutante exige verify read-only', () => {
    const entries = [{ kind: 'action', mutates: true, cleanup: null }]
    expect(resultContractIssues({
      name: 'AT-1', result: 'El metadata queda visible', result_kind: 'state',
      mutates: true,
    }, 'AT-1', { contractMode: 'strict', automated: true, entries }))
      .toContainEqual(expect.stringContaining('kind": "verify"'))
    expect(resultContractIssues({
      name: 'AT-1', result: 'El metadata queda visible', result_kind: 'state',
      mutates: true,
    }, 'AT-1', {
      contractMode: 'strict', automated: true,
      entries: [...entries, { kind: 'verify', readOnly: true }],
    })).toEqual([])
  })

  test('automated no acepta result_kind=manual', () => {
    expect(resultContractIssues({
      name: 'AT-1', result: 'El operador ve el estado', result_kind: 'manual',
    }, 'AT-1', { contractMode: 'strict', automated: true }))
      .toContainEqual(expect.stringContaining('manual_tests'))
  })
})
