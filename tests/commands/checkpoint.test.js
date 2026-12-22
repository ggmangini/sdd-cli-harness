import { printQaCheckpointSummary } from '../../src/commands/approve.js'

describe('checkpoint de matriz', () => {
  test('muestra tipos y granularidad, no solo conteos', () => {
    const lines = []
    const original = console.log
    console.log = (...args) => lines.push(args.join(' '))
    try {
      printQaCheckpointSummary({
        featureId: 'P-1',
        qaJson: {
          automated_tests: [
            { name: 'AT-1', type: 'live-api', granularity: ['harness:tc-integration'] },
            { name: 'AT-2', type: 'static', granularity: ['harness:tc-security'] },
          ],
          manual_tests: [{ name: 'MT-1', type: 'manual' }],
        },
      })
    } finally {
      console.log = original
    }
    expect(lines.join('\n')).toContain('Tipos:')
    expect(lines.join('\n')).toContain('1 live-api')
    expect(lines.join('\n')).toContain('Granularidad:')
    expect(lines.join('\n')).toContain('harness:tc-integration')
  })
})
