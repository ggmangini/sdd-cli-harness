import { matrixBudgetIssues } from '../../src/qa/matrixBudget.js'

describe('matrix budget (A-02)', () => {
  test('detecta checks por test y por artefacto por encima del presupuesto', () => {
    const matrix = {
      automated_tests: [
        { name: 'T1', artifact: 'src/a.js', checks: [{ command: 'a' }, { command: 'b' }, { command: 'c' }] },
        { name: 'T2', artifact: 'src/a.js', checks: [{ command: 'd' }, { command: 'e' }] },
      ],
      manual_tests: [],
    }
    const issues = matrixBudgetIssues(matrix, { max_checks_per_test: 2, max_checks_per_artifact: 4 })
    expect(issues.some(i => i.includes('T1'))).toBe(true)
    expect(issues.some(i => i.includes('src/a.js'))).toBe(true)
    expect(matrixBudgetIssues(matrix, { max_checks_per_test: 5, max_checks_per_artifact: 10 })).toEqual([])
  })
})
