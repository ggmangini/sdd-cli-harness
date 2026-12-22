import os from 'os'
import { join } from 'path'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'fs/promises'
import { renderQaMatrixMarkdown, syncQaMatrixMarkdown } from '../../src/qa/matrixMarkdown.js'

const matrix = {
  feature: 'PROJ-1',
  automated_tests: [{
    name: 'AT-ONE',
    artifact: 'src/a.ts | endpoint /a',
    type: 'static',
    covers: ['R1.1', 'R1.2'],
    description: 'cubre | dos',
    expected: 'ok',
    checks: ['node -e "process.exit(0)"'],
  }],
  manual_tests: [{
    name: 'MT-ONE',
    artifact: 'UI checkout',
    covers: ['R2.1'],
    steps: 'abrir',
    expected: 'visible',
  }],
}

describe('qa_matrix.md generado desde JSON', () => {
  test('la cobertura y los tests se renderizan desde el JSON', () => {
    const md = renderQaMatrixMarkdown(matrix)
    expect(md).toContain('# QA Matrix: PROJ-1')
    expect(md).toContain('| R1.1 | AT-ONE | static |')
    expect(md).toContain('| R2.1 | MT-ONE | manual |')
    expect(md).toContain('### AT-ONE')
    expect(md).toContain('**Tipo:** static')
    expect(md).toContain('**Tipo:** manual')
    expect(md).toContain('Cobertura viva:')
    expect(md).toContain('**Artefacto:** src/a.ts | endpoint /a')
    expect(md).toContain('**Cubre:** R1.1, R1.2')
    expect(md).toContain('node -e "process.exit(0)"')
    expect(md).not.toContain('diario de entorno')
  })

  test('sync escribe el .md desde qa_matrix.json', async () => {
    const cwd = await mkdtemp(join(os.tmpdir(), 'harness-md-'))
    try {
      const dir = join(cwd, 'progress', 'PROJ-1')
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'qa_matrix.json'), JSON.stringify(matrix), 'utf8')
      const path = await syncQaMatrixMarkdown('PROJ-1', cwd)
      const md = await readFile(path, 'utf8')
      expect(md).toContain('Generado por harness desde `qa_matrix.json`')
      expect(md).toContain('### MT-ONE')
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })

  test('muestra brechas y waivers de cobertura conductual', () => {
    const md = renderQaMatrixMarkdown({
      feature: 'P-1',
      automated_tests: [
        { name: 'AT-GAP', artifact: 'src/a.js', covers: ['R1.1'], basis: 'requirement', type: 'static', check: 'node -e "0"' },
        { name: 'AT-WAIVED', artifact: 'src/a.js', covers: ['R2.1'], basis: 'requirement', type: 'static', static_reason: 'no se puede ejercitar sin hardware real', check: 'node -e "0"' },
        { name: 'AT-SEC', artifact: 'src/a.js', covers: ['R3.1'], basis: 'security', source: ['policy'], type: 'static', check: 'node -e "0"' },
      ],
      manual_tests: [],
    })
    expect(md).toContain('### Brechas de comportamiento')
    expect(md).toContain('R1.1')
    expect(md).toContain('### Waivers de cobertura estática')
    expect(md).toContain('R2.1')
    expect(md).toContain('### Cobertura no conductual')
    expect(md).toContain('R3.1')
  })
})
