import { PROMOTE_USAGE, PROMOTE_ALIAS, PROMOTE_CONTRACT, promoteUsage, promoteHelp } from '../../src/graphify/promoteContract.js'

describe('promote contract', () => {
  test('canónico es el artefacto; el .core.md es alias', () => {
    expect(PROMOTE_USAGE).toContain('harness promote <artefacto>')
    expect(PROMOTE_ALIAS).toContain('.core.md')
    expect(PROMOTE_CONTRACT).toMatch(/\.core\.md hermano/)
    expect(promoteUsage('decision')).toBe('harness promote <artefacto> --category decision')
    expect(promoteHelp('decision')).toContain('Alias:')
  })
})
