import {
  parseNameStatus,
  parsePorcelainZ,
} from '../../src/git/changedFiles.js'

describe('changedFiles parsers', () => {
  test('parseNameStatus distingue D y R', () => {
    const parsed = parseNameStatus([
      'M\tsrc/a.js',
      'D\tsrc/deleted.js',
      'R100\tsrc/old.js\tsrc/new.js',
      'A\tsrc/added.js',
    ].join('\n'))
    expect(parsed.paths.has('src/a.js')).toBe(true)
    expect(parsed.deleted.has('src/deleted.js')).toBe(true)
    expect(parsed.renamed.has('src/old.js')).toBe(true)
    expect(parsed.renamed.has('src/new.js')).toBe(true)
    expect(parsed.paths.has('src/added.js')).toBe(true)
  })

  test('parsePorcelainZ distingue D y R con separador NUL', () => {
    const raw = [
      ' M src/a.js',
      ' D src/deleted.js',
      'R  src/old.js',
      'src/new.js',
      '?? src/untracked.js',
      '',
    ].join('\0')
    const parsed = parsePorcelainZ(raw)
    expect(parsed.deleted.has('src/deleted.js')).toBe(true)
    expect(parsed.renamed.has('src/old.js')).toBe(true)
    expect(parsed.renamed.has('src/new.js')).toBe(true)
    expect(parsed.paths.has('src/untracked.js')).toBe(true)
  })
})
