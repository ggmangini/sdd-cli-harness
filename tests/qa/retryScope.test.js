import { retryNamesForChanged } from '../../src/qa/retryScope.js'

describe('alcance del retry', () => {
  const qaMatrix = {
    automated_tests: [
      { name: 'AT-A', artifact: 'src/a.js', check: 'echo a' },
      { name: 'AT-B', artifact: 'src/b.js', check: 'echo b' },
      { name: 'AT-GLOBAL', check: 'echo g' },
    ],
    manual_tests: [],
  }

  test('recorta failed a los tests impactados por archivos cambiados', () => {
    expect(retryNamesForChanged({
      failedNames: ['AT-A', 'AT-B'],
      qaMatrix,
      changedFiles: ['src/a.js'],
    })).toEqual(['AT-A'])
  })

  test('sin intersección vuelve a todos los fallidos (no oculta fallos)', () => {
    expect(retryNamesForChanged({
      failedNames: ['AT-A', 'AT-B'],
      qaMatrix,
      changedFiles: ['src/otro.js'],
    })).toEqual(['AT-A', 'AT-B'])
  })

  test('full, sin lista o lista vacía no recorta', () => {
    expect(retryNamesForChanged({
      failedNames: ['AT-A', 'AT-B'], qaMatrix, changedFiles: ['src/a.js'], full: true,
    })).toEqual(['AT-A', 'AT-B'])
    expect(retryNamesForChanged({
      failedNames: ['AT-A', 'AT-B'], qaMatrix, changedFiles: null,
    })).toEqual(['AT-A', 'AT-B'])
    expect(retryNamesForChanged({
      failedNames: ['AT-A', 'AT-B'], qaMatrix, changedFiles: [],
    })).toEqual(['AT-A', 'AT-B'])
  })

  test('sin fallidos no hay retry', () => {
    expect(retryNamesForChanged({ failedNames: [], qaMatrix, changedFiles: ['src/a.js'] })).toEqual([])
  })
})
