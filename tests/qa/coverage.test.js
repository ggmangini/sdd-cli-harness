import {
  inferCheckType,
  coverageByRequirement,
  coverageSummary,
} from '../../src/qa/coverage.js'

const matrix = {
  automated_tests: [
    {
      name: 'AT-STATIC',
      covers: ['R1.1'],
      check: 'node -e "process.exit(0)"',
    },
    {
      name: 'AT-DB',
      type: 'live-db',
      covers: ['R1.2'],
      check: 'psql -c "select 1"',
    },
    {
      name: 'AT-UI',
      ui: true,
      covers: ['R1.3'],
      check: 'npx playwright test',
    },
  ],
  manual_tests: [{
    name: 'MT-MANUAL',
    covers: ['R1.4'],
    steps: 'abrir',
    expected: 'visible',
  }],
}

describe('coverage por tipo', () => {
  test('infiere static, live-db, live-ui y manual', () => {
    expect(inferCheckType(matrix.automated_tests[0])).toBe('static')
    expect(inferCheckType(matrix.automated_tests[1])).toBe('live-db')
    expect(inferCheckType(matrix.automated_tests[2])).toBe('live-ui')
    expect(inferCheckType(matrix.manual_tests[0], { manual: true })).toBe('manual')
  })

  test('marca requisitos solo estáticos y no cuenta manual como vivo', () => {
    const rows = coverageByRequirement(matrix)
    expect(rows.find(row => row.requirement === 'R1.1').staticOnly).toBe(true)
    expect(rows.find(row => row.requirement === 'R1.3').live).toBe(true)
    expect(rows.find(row => row.requirement === 'R1.4').manualOnly).toBe(true)
    expect(rows.find(row => row.requirement === 'R1.4').live).toBe(false)
  })

  test('resumen separa automatizados de manuales y calcula cobertura viva', () => {
    const summary = coverageSummary(matrix)
    expect(summary.automatedCount).toBe(3)
    expect(summary.manualCount).toBe(1)
    expect(summary.counts.static).toBe(1)
    expect(summary.counts['live-db']).toBe(1)
    expect(summary.counts['live-ui']).toBe(1)
    expect(summary.counts.manual).toBe(1)
    expect(summary.staticOnly.map(row => row.requirement)).toEqual(['R1.1'])
    expect(summary.liveCoveragePercent).toBe(50)
  })

  test('declara tipo explícito y respeta mayúsculas', () => {
    expect(inferCheckType({ type: 'LIVE-API', check: 'node -e "x"' })).toBe('live-api')
    expect(inferCheckType({ check: 'curl http://localhost:3000/api' })).toBe('live-api')
  })
})
