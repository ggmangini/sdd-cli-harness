import { parseCoverageText } from '../../src/qa/coverage.js'

describe('parseCoverage (M20.3)', () => {
  test('lcov', () => {
    const lcov = ['SF:a.js', 'LF:10', 'LH:8', 'BRF:4', 'BRH:3', 'FNF:2', 'FNH:2', 'end_of_record'].join('\n')
    const c = parseCoverageText(lcov, 'lcov')
    expect(c.lines).toEqual({ covered: 8, total: 10, pct: 80 })
    expect(c.branches.pct).toBe(75)
    expect(c.functions.pct).toBe(100)
  })

  test('cobertura', () => {
    const c = parseCoverageText('<coverage line-rate="0.85" branch-rate="0.5"></coverage>', 'cobertura')
    expect(c.lines.pct).toBe(85)
  })

  test('jacoco (último counter LINE = total)', () => {
    const jacoco = `<report>
      <package><counter type="LINE" missed="5" covered="5"/></package>
      <counter type="LINE" missed="2" covered="8"/>
      <counter type="BRANCH" missed="1" covered="1"/>
    </report>`
    const c = parseCoverageText(jacoco, 'jacoco')
    expect(c.lines).toEqual({ covered: 8, total: 10, pct: 80 })
  })

  test('json-summary', () => {
    const json = JSON.stringify({ total: { lines: { covered: 8, total: 10, pct: 80 }, branches: { covered: 3, total: 4, pct: 75 } } })
    const c = parseCoverageText(json, 'json-summary')
    expect(c.lines.pct).toBe(80)
    expect(c.branches.pct).toBe(75)
  })

  test('formato desconocido lanza', () => {
    expect(() => parseCoverageText('', 'nope')).toThrow(/no soportado/)
  })
})
