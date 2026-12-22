import { selectPassedAutomated } from '../../src/jira/testCases.js'

describe('selectPassedAutomated — evidencia por test', () => {
  test('un verde global sin nombres no marca nada', () => {
    expect(selectPassedAutomated(['AT-1', 'AT-2'], [], true)).toEqual([])
  })

  test('solo marca los nombres que aparecen en la evidencia', () => {
    expect(selectPassedAutomated(['AT-1', 'AT-2'], ['AT-1'], false)).toEqual(['AT-1'])
  })

  test('trustGlobal es una decisión explícita', () => {
    expect(selectPassedAutomated(['AT-1', 'AT-2'], [], true, { trustGlobal: true }))
      .toEqual(['AT-1', 'AT-2'])
  })
})
