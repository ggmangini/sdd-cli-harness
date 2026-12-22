import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  selectMatrixTests,
  testTouchesFiles,
  isImpactIgnored,
  changedFilesForImpact,
} from '../../src/qa/impact.js'
import { runMatrixChecks } from '../../src/qa/matrixChecks.js'

const matrix = {
  automated_tests: [
    { name: 'AT-FOO', artifact: 'src/foo.js', check: 'node -e "process.exit(0)"' },
    { name: 'AT-BAR', artifact: 'src/bar.js', check: 'node -e "process.exit(0)"' },
    { name: 'AT-GLOBAL', artifact: '', check: 'node -e "process.exit(0)"' },
    { name: 'AT-FLOW', artifact: 'endpoint POST /api/x', check: 'node -e "process.exit(0)"' },
  ],
  manual_tests: [],
}

describe('impact map de matrix checks', () => {
  test('selecciona solo los tests del archivo cambiado y los globales', () => {
    const res = selectMatrixTests(matrix, { changedFiles: ['src/foo.js'] })
    expect(res.selected.map(t => t.name)).toEqual(['AT-FOO', 'AT-GLOBAL', 'AT-FLOW'])
    expect(res.skipped.map(t => t.name)).toEqual(['AT-BAR'])
  })

  test('cambiar solo estado no ejecuta los checks de código', () => {
    const res = selectMatrixTests(matrix, { changedFiles: ['progress/PROJ-1/impl.json'] })
    expect(res.selected.map(t => t.name)).toEqual(['AT-GLOBAL', 'AT-FLOW'])
    expect(res.skipped.map(t => t.name)).toEqual(['AT-FOO', 'AT-BAR'])
  })

  test('full ignora el mapa de impacto y onlyNames fuerza el retry', () => {
    expect(selectMatrixTests(matrix, { changedFiles: ['src/foo.js'], full: true })
      .selected.map(t => t.name)).toEqual(['AT-FOO', 'AT-BAR', 'AT-GLOBAL', 'AT-FLOW'])
    expect(selectMatrixTests(matrix, { changedFiles: ['src/foo.js'], onlyNames: ['AT-BAR'] })
      .selected.map(t => t.name)).toEqual(['AT-BAR'])
  })

  test('A-33 opt-in: artifact bajo progress/<ticket> se selecciona por path exacto', () => {
    const withTicketFixture = {
      automated_tests: [
        ...matrix.automated_tests,
        { name: 'AT-FIXTURE', artifact: 'progress/PROJ-1/fixtures/user.json', check: 'node -e "process.exit(0)"' },
      ],
      manual_tests: [],
    }
    const disabled = selectMatrixTests(withTicketFixture, {
      changedFiles: ['progress/PROJ-1/fixtures/user.json'],
      ticketId: 'PROJ-1',
    })
    expect(disabled.selected.map(t => t.name)).not.toContain('AT-FIXTURE')

    const enabled = selectMatrixTests(withTicketFixture, {
      changedFiles: ['progress/PROJ-1/fixtures/user.json'],
      ticketId: 'PROJ-1',
      includeTicketArtifacts: true,
    })
    expect(enabled.selected.map(t => t.name)).toEqual([
      'AT-GLOBAL', 'AT-FLOW', 'AT-FIXTURE',
    ])
  })

  test('global: true se ejecuta siempre aunque declare artifact de ruta no tocado', () => {
    const withGlobal = {
      automated_tests: [
        ...matrix.automated_tests,
        { name: 'AT-GATE-TSC-BUILD', artifact: 'package.json', global: true, check: 'node -e "process.exit(0)"' },
      ],
      manual_tests: [],
    }
    const res = selectMatrixTests(withGlobal, { changedFiles: ['src/foo.js'] })
    expect(res.selected.map(t => t.name)).toContain('AT-GATE-TSC-BUILD')
    expect(res.skipped.map(t => t.name)).not.toContain('AT-GATE-TSC-BUILD')
    expect(testTouchesFiles(withGlobal.automated_tests.at(-1), ['src/foo.js'])).toBe(true)
    const noChanges = selectMatrixTests(withGlobal, { changedFiles: ['progress/PROJ-1/impl.json'] })
    expect(noChanges.selected.map(t => t.name)).toContain('AT-GATE-TSC-BUILD')
  })

  test('artifacts de ruta y de flujo', () => {
    expect(testTouchesFiles(matrix.automated_tests[0], ['src/foo.js'])).toBe(true)
    expect(testTouchesFiles(matrix.automated_tests[1], ['src/foo.js'])).toBe(false)
    expect(testTouchesFiles(matrix.automated_tests[3], ['src/foo.js'])).toBe(true)
    expect(isImpactIgnored('progress/PROJ-1/impl.json')).toBe(true)
    expect(isImpactIgnored('src/foo.js')).toBe(false)
  })

  test('A-28: artifact de directorio con barra final matchea archivos dentro', () => {
    expect(testTouchesFiles({ artifact: 'src/' }, ['src/constants/x.ts'])).toBe(true)
    expect(testTouchesFiles({ artifact: 'src/' }, ['docs/architecture.md'])).toBe(false)
    expect(testTouchesFiles({ artifact: 'docs/' }, ['docs/architecture.md'])).toBe(true)
  })

  test('runMatrixChecks respeta la selección y no ejecuta los omitidos', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'impact-'))
    try {
      mkdirSync(join(dir, 'src'), { recursive: true })
      writeFileSync(join(dir, 'src', 'foo.js'), '// foo\n')
      writeFileSync(join(dir, 'src', 'bar.js'), '// bar\n')
      const res = await runMatrixChecks(matrix, dir, { changedFiles: ['src/foo.js'] })
      expect(res.ranAny).toBe(true)
      expect(res.selected).toEqual(['AT-FOO', 'AT-GLOBAL', 'AT-FLOW'])
      expect(res.skipped).toEqual(['AT-BAR'])
      expect(res.failed).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('fail-open: un artifact de ruta inexistente no se omite', () => {
    const withTypo = {
      automated_tests: [
        ...matrix.automated_tests,
        { name: 'AT-TYPO', artifact: 'src/typo.js', check: 'node -e "process.exit(0)"' },
      ],
      manual_tests: [],
    }
    const res = selectMatrixTests(withTypo, {
      changedFiles: ['src/foo.js'],
      fileExists: (file) => file === 'src/foo.js' || file === 'src/bar.js',
    })
    expect(res.selected.map(t => t.name)).toContain('AT-TYPO')
  })

  test('declaredOnly usa files_modified y excluye progreso', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'impact-'))
    try {
      mkdirSync(join(dir, 'src'), { recursive: true })
      writeFileSync(join(dir, 'src', 'foo.js'), '// foo\n')
      const files = await changedFilesForImpact(dir, null, {
        declaredOnly: true,
        filesModified: ['src/foo.js', 'progress/PROJ-1/impl.json'],
      })
      expect(files).toEqual(['src/foo.js'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('sin repo devuelve null y no revienta', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'impact-'))
    try {
      expect(await changedFilesForImpact(dir)).toBe(null)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
