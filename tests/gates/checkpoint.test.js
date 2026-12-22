import { matrixDeclaresTests } from '../../src/gates/checkpoint.js'

describe('merge gate', () => {
  test('distingue matriz con tests de matriz vacía', () => {
    expect(matrixDeclaresTests({ automated_tests: [{}], manual_tests: [] })).toBe(true)
    expect(matrixDeclaresTests({ automated_tests: [], manual_tests: [{}] })).toBe(true)
    expect(matrixDeclaresTests({ automated_tests: [], manual_tests: [] })).toBe(false)
    expect(matrixDeclaresTests(null)).toBe(false)
  })
})
