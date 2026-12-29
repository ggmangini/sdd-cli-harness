import { printQaCheckpointSummary, needsManualDoneConfirmation } from '../../src/commands/approve.js'

function capture(fn) {
  const lines = []
  const orig = console.log
  console.log = (...args) => lines.push(args.join(' '))
  try {
    fn()
  } finally {
    console.log = orig
  }
  return lines
}

describe('resumen de checkpoint de matriz', () => {
  test('muestra conteos y ruta, nunca los comandos de check', () => {
    const lines = capture(() => printQaCheckpointSummary({
      featureId: 'PROJ-1',
      qaJson: {
        automated_tests: [{
          name: 'AT-1',
          checks: ['npm test -- --grep AT-1', 'curl -sf http://localhost:3000/health'],
        }],
        manual_tests: [{ name: 'MT-1' }],
      },
      plan: { create: [{}], update: [], retire: [{}] },
    }))

    const text = lines.join('\n')
    expect(lines.length).toBeLessThanOrEqual(10)
    expect(text).toContain('Tests: 2 (1 automático + 1 manual)')
    expect(text).toContain('Checks: 2')
    expect(text).toContain('TCs: 1 crear, 0 actualizar, 1 retirar')
    expect(text).toContain('progress/PROJ-1/qa_matrix.md')
    expect(text).not.toContain('npm test')
    expect(text).not.toContain('curl -sf')
  })

  test('CLI-7: sólo pide confirmación manual si la matriz tiene manual_tests', () => {
    expect(needsManualDoneConfirmation({ automated_tests: [{}], manual_tests: [] })).toBe(false)
    expect(needsManualDoneConfirmation({ automated_tests: [{}], manual_tests: [{ name: 'MT-1' }] })).toBe(true)
    expect(needsManualDoneConfirmation(null)).toBe(true)
  })

  test('muestra costo estimado con historial sin lanzar', () => {
    const lines = capture(() => printQaCheckpointSummary({
      featureId: 'PROJ-1',
      qaJson: {
        automated_tests: [{
          name: 'AT-1',
          checks: ['npm test -- --grep AT-1'],
        }],
        manual_tests: [],
      },
      history: { 'npm test -- --grep AT-1': [1000, 1200, 1100] },
      execution: {},
    }))
    expect(lines.join('\n')).toContain('Costo estimado')
  })
})
