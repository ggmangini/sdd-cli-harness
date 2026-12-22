import { classifyQualityCommand, mapQualityChecks, qualityInputHash } from '../../src/qa/qualityChecks.js'

describe('classifyQualityCommand (M20.2)', () => {
  test('lint/typecheck/format/coverage/security', () => {
    expect(classifyQualityCommand('npm run lint')).toMatchObject({ name: 'lint', scope: 'changed', phase: 'fast' })
    expect(classifyQualityCommand('npx tsc --noEmit')).toMatchObject({ name: 'typecheck', scope: 'full', phase: 'fast' })
    expect(classifyQualityCommand('npm run format')).toMatchObject({ name: 'format', scope: 'changed', phase: 'fast' })
    expect(classifyQualityCommand('npm run coverage')).toMatchObject({ name: 'coverage', scope: 'full', phase: 'final' })
    expect(classifyQualityCommand('npm audit --audit-level=high')).toMatchObject({ name: 'security', scope: 'full', phase: 'final' })
  })

  test('test/e2e NO es quality', () => {
    expect(classifyQualityCommand('npm test')).toBeNull()
    expect(classifyQualityCommand('npx vitest run')).toBeNull()
    expect(classifyQualityCommand('pytest')).toBeNull()
  })
})

describe('mapQualityChecks (M20.2)', () => {
  test('CI required gana en blocking; config-only se conserva', () => {
    const checks = mapQualityChecks({
      ciChecks: [{ command: 'npm run lint', required: true, source: '.github/workflows/ci.yml' }],
      config: { qa: { quality: [ { name: 'lint', command: 'npm run lint', blocking: false }, { name: 'format', command: 'npm run format', blocking: false } ] } },
    })
    const lint = checks.find(c => c.name === 'lint')
    expect(lint.blocking).toBe(true) // CI required gana
    expect(lint.scope).toBe('changed')
    const format = checks.find(c => c.name === 'format')
    expect(format.source).toBe('config')
  })

  test('threshold del config se preserva al mapear CI', () => {
    const checks = mapQualityChecks({
      ciChecks: [{ command: 'npm run coverage', required: false }],
      config: { qa: { quality: [{ name: 'coverage', command: 'npm run coverage', threshold: 80 }] } },
    })
    expect(checks.find(c => c.name === 'coverage').threshold).toBe(80)
  })
})

describe('qualityInputHash (M20.4)', () => {
  test('incluye ci_config_hash e impl_hash', () => {
    const check = { command: 'npm run lint', scope: 'changed' }
    const a = qualityInputHash(check, ['a.js'], { ciConfigHash: 'c1', implHash: 'i1' })
    const b = qualityInputHash(check, ['a.js'], { ciConfigHash: 'c2', implHash: 'i1' })
    const c = qualityInputHash(check, ['a.js'], { ciConfigHash: 'c1', implHash: 'i1' })
    expect(a).toBe(c)
    expect(a).not.toBe(b)
  })
})
