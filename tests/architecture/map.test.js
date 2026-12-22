import { extractCodeMap, checkPathConformity } from '../../src/architecture/map.js'

describe('extractCodeMap', () => {
  test('encuentra sección y dirs con backticks', () => {
    const md = '# Architecture\n\n## Mapa de código\n\n- app → `src/app/`\n- migraciones → `db/migrations/`\n\n## Otro\n\nx\n'
    const { found, dirs } = extractCodeMap(md)
    expect(found).toBe(true)
    expect(dirs).toEqual(['db/migrations/', 'src/app/'])
  })

  test('acepta encabezados equivalentes', () => {
    for (const h of ['## Code map', '## Estructura del proyecto', '## MAPA DE CÓDIGO']) {
      expect(extractCodeMap(`# A\n\n${h}\n\n- x → \`src/x/\`\n`).found).toBe(true)
    }
  })

  test('sin sección o vacía: found false (el CLI no inventa)', () => {
    expect(extractCodeMap('# Architecture\n\n## Stack\n\nnode\n').found).toBe(false)
    expect(extractCodeMap('## Mapa de código\n\n_TODO: definir_\n').found).toBe(false)
    expect(extractCodeMap('').found).toBe(false)
    expect(extractCodeMap(null).found).toBe(false)
  })
})

describe('checkPathConformity', () => {
  const dirs = ['src/app/', 'db/migrations/']
  test('bajo el mapa pasa', () => {
    expect(checkPathConformity({ files: ['src/app/a.ts', 'db/migrations/V1__x.sql'], mapDirs: dirs, tasksText: '' })).toEqual([])
  })
  test('declarado en tasks.md pasa aunque esté fuera del mapa', () => {
    expect(checkPathConformity({ files: ['scripts/one-off.sh'], mapDirs: dirs, tasksText: '- [ ] T1 crear scripts/one-off.sh' })).toEqual([])
  })
  test('fuera de ambos: violación con motivo', () => {
    const v = checkPathConformity({ files: ['random/lugar/x.ts'], mapDirs: dirs, tasksText: 'nada' })
    expect(v.length).toBe(1)
    expect(v[0].file).toBe('random/lugar/x.ts')
    expect(v[0].reason).toMatch(/Mapa de código/)
  })
  test('normaliza backslashes y ./', () => {
    expect(checkPathConformity({ files: ['.\\src\\app\\a.ts'], mapDirs: dirs, tasksText: '' })).toEqual([])
  })
})
