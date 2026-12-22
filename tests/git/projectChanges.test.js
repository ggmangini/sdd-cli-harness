import { parseTrackedDirtyFiles, formatProjectChangesNotice } from '../../src/git/projectChanges.js'

describe('cambios de proyecto/base genéricos (CLI-34-11)', () => {
  test('parsea porcelain tracked (incluye renombres y espacios)', () => {
    const text = [
      ' M docker-compose.yml',
      'M  docs/arquitectura.md',
      'R  old/config.json -> harness.config.json',
      ' D src/legacy.js',
    ].join('\n')
    expect(parseTrackedDirtyFiles(text)).toEqual([
      'docker-compose.yml',
      'docs/arquitectura.md',
      'harness.config.json',
      'src/legacy.js',
    ])
  })

  test('el aviso es genérico: sirve para cualquier archivo y menciona harness base commit', () => {
    const notice = formatProjectChangesNotice(['pom.xml', 'settings.json'], { baseBranch: 'main' })
    expect(notice).toContain('pom.xml')
    expect(notice).toContain('settings.json')
    expect(notice).toContain('harness base commit <archivos...>')
    expect(notice).toContain('main')
    expect(formatProjectChangesNotice([])).toBe('')
  })
})
