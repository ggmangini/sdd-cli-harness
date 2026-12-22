import {
  categoryForFile,
  fileContentHash,
  planIncrementalIndex,
} from '../../src/graphify/indexer.js'

describe('Graphify — clasificación de archivos', () => {
  test('asigna categorías útiles al índice de proyecto', () => {
    expect(categoryForFile('docs/architecture.md')).toBe('decision')
    expect(categoryForFile('docs/lecciones.md')).toBe('lesson')
    expect(categoryForFile('docs/conventions.md')).toBe('guideline')
    expect(categoryForFile('src/fields/foo.ts')).toBe('component')
    expect(categoryForFile('README.md')).toBe('general')
  })
})

describe('Graphify — índice incremental', () => {
  test('hash estable y distinto por contenido', () => {
    expect(fileContentHash('hola')).toBe(fileContentHash('hola'))
    expect(fileContentHash('hola')).not.toBe(fileContentHash('otra'))
  })

  test('clasifica cambiados, sin cambios y borrados', () => {
    const state = {
      project: 'PROJ',
      files: {
        'src/a.ts': { hash: 'h1' },
        'src/b.ts': { hash: 'h2' },
        'src/old.ts': { hash: 'h0' },
      },
    }
    const plan = planIncrementalIndex({
      current: [
        { path: 'src/a.ts', hash: 'h1' },
        { path: 'src/b.ts', hash: 'h2-new' },
        { path: 'src/c.ts', hash: 'h3' },
      ],
      state,
    })
    expect(plan.unchanged).toEqual(['src/a.ts'])
    expect(plan.changed).toEqual(['src/b.ts', 'src/c.ts'])
    expect(plan.removed).toEqual(['src/old.ts'])
  })

  test('sin estado previo indexa todo', () => {
    const plan = planIncrementalIndex({
      current: [{ path: 'src/a.ts', hash: 'h1' }],
      state: null,
    })
    expect(plan.changed).toEqual(['src/a.ts'])
    expect(plan.unchanged).toEqual([])
    expect(plan.removed).toEqual([])
  })
})
