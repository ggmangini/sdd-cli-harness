import { selectTests, globToRegex, matchesGlobs, inputFiles } from '../../src/qa/selectTests.js'

describe('globs de inputs', () => {
  test('** matchea cero o más dirs', () => {
    expect(globToRegex('src/**/*.js').test('src/a.js')).toBe(true)
    expect(globToRegex('src/**/*.js').test('src/a/b.js')).toBe(true)
    expect(globToRegex('src/**/*.js').test('src/a/b.ts')).toBe(false)
  })

  test('negación !', () => {
    expect(matchesGlobs('src/orders/x.js', ['src/orders/**'])).toBe(true)
    expect(matchesGlobs('src/orders/legacy/x.js', ['src/orders/**', '!src/orders/legacy/**'])).toBe(false)
  })

  test('inputFiles: array, objeto y ausente', () => {
    expect(inputFiles({ inputs: ['src/**'] })).toEqual({ files: ['src/**'], declared: true })
    expect(inputFiles({ inputs: { files: ['a/**'] } })).toEqual({ files: ['a/**'], declared: true })
    expect(inputFiles({})).toEqual({ files: [], declared: false })
    expect(inputFiles({ inputs: { files: [] } })).toEqual({ files: [], declared: false })
  })
})

describe('selectTests (M23.3)', () => {
  const tests = [
    { name: 'A', inputs: { files: ['src/orders/**'] } },
    { name: 'B', inputs: { files: ['src/billing/**'] } },
    { name: 'C' },
    { name: 'G', global: true },
  ]

  test('input match → ejecuta; no match → omite; sin inputs → ejecuta+unknown', () => {
    const r = selectTests({ tests, changedFiles: ['src/orders/x.js'] })
    const sel = r.selected.map(s => s.name)
    expect(sel).toContain('A')
    expect(sel).toContain('C') // sin inputs: ejecuta
    expect(sel).toContain('G') // global
    expect(r.skipped.map(s => s.name)).toContain('B')
    expect(r.unknown.map(u => u.name)).toContain('C')
  })

  test('sin diff → full', () => {
    const r = selectTests({ tests, changedFiles: null })
    expect(r.full).toBe(true)
    expect(r.selected.length).toBe(4)
  })

  test('full fuerza todo', () => {
    const r = selectTests({ tests, changedFiles: ['src/orders/x.js'], full: true })
    expect(r.selected.length).toBe(4)
    expect(r.skipped).toHaveLength(0)
  })

  test('onlyNames gana', () => {
    const r = selectTests({ tests, changedFiles: ['src/orders/x.js'], onlyNames: ['B'] })
    expect(r.selected.map(s => s.name)).toEqual(['B'])
  })

  test('coverage es aditivo (nunca omite)', () => {
    const r = selectTests({ tests, changedFiles: ['src/orders/x.js'], coverageTestNames: ['B'] })
    expect(r.selected.map(s => s.name)).toContain('B')
  })
})
