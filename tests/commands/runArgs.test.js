import { startArgs, docsArgs, testsArgs } from '../../src/commands/run.js'

describe('run - el pipeline no aprueba por el humano', () => {
  test('docs/tests no inyectan --approve-matrix ni --non-interactive implícito', () => {
    const docs = docsArgs('PROJ-1', {})
    const tests = testsArgs('PROJ-1', {})

    expect(docs).toEqual(['approve', 'docs', 'PROJ-1'])
    expect(tests).toEqual(['approve', 'tests', 'PROJ-1'])
    expect(docs).not.toContain('--approve-matrix')
    expect(tests).not.toContain('--approve-matrix')
    expect(docs).not.toContain('--non-interactive')
    expect(tests).not.toContain('--non-interactive')
  })

  test('--non-interactive explícito se propaga sin aprobar la matriz', () => {
    expect(docsArgs('PROJ-1', { nonInteractive: true }))
      .toEqual(['approve', 'docs', 'PROJ-1', '--non-interactive'])
    expect(testsArgs('PROJ-1', { nonInteractive: true }))
      .toEqual(['approve', 'tests', 'PROJ-1', '--non-interactive'])
  })

  test('start conserva --yes pero no fuerza modo no interactivo', () => {
    const args = startArgs('PROJ-1', {})
    expect(args).toContain('--yes')
    expect(args).not.toContain('--non-interactive')
    expect(startArgs('PROJ-1', { nonInteractive: true })).toContain('--non-interactive')
  })

  test('--full y --accept-not-run se propagan a approve tests', () => {
    expect(testsArgs('PROJ-1', { full: true })).toContain('--full')
    const args = testsArgs('PROJ-1', { acceptNotRun: 'ya instalado' })
    expect(args).toContain('--accept-not-run')
    expect(args).toContain('ya instalado')
  })
})
