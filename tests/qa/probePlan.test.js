import { probePlanIssues } from '../../src/qa/probePlan.js'

describe('probe_plan verificable', () => {
  test('rechaza planes genéricos o vacíos conceptualmente', () => {
    expect(probePlanIssues({ probe_plan: 'ok' }, { type: 'live-db' }).length).toBeGreaterThan(0)
    expect(probePlanIssues({ probe_plan: 'se probará en Gate 2' }, { type: 'live-db' }).length).toBeGreaterThan(0)
    expect(probePlanIssues({}, { type: 'live-db' })).toEqual([])
  })

  test('live-db exige indicar verificación read-only de schema físico', () => {
    expect(probePlanIssues(
      { probe_plan: 'Verificar el comportamiento en Gate 2 contra la base local cuando esté lista' },
      { type: 'live-db' }
    ).join(' ')).toMatch(/schema físico/)
    expect(probePlanIssues(
      { probe_plan: 'Ejecutar SELECT table_name, column_name FROM information_schema.columns WHERE table_name = X antes de Gate 2' },
      { type: 'live-db' }
    )).toEqual([])
  })

  test('live-api acepta plan concreto sin exigir schema DB', () => {
    expect(probePlanIssues(
      { probe_plan: 'Llamar GET /health en read-only y verificar status 200 antes de implementar' },
      { type: 'live-api' }
    )).toEqual([])
  })
})
