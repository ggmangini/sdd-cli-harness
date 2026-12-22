import {
  normalizeConfig,
  toV2Config,
  stableStringify,
  configSha256,
} from '../../src/config/normalize.js'

describe('normalizeConfig (aliases legacy → v2)', () => {
  test('eleva qa.test_command → qa.runner.command sin borrar el alias', () => {
    const out = normalizeConfig({ qa: { test_command: 'npm test' } })
    expect(out.qa.runner.command).toBe('npm test')
    expect(out.qa.test_command).toBe('npm test') // se conserva para consumidores legacy
  })

  test('eleva timeout/result_file/result_format → qa.runner.*', () => {
    const out = normalizeConfig({
      qa: {
        test_timeout_ms: 42000,
        test_result_file: 'test-results/junit.xml',
        test_result_format: 'junit',
      },
    })
    expect(out.qa.runner).toMatchObject({
      timeout_ms: 42000,
      result_file: 'test-results/junit.xml',
      result_format: 'junit',
    })
  })

  test('la forma v2 gana sobre el alias legacy', () => {
    const out = normalizeConfig({
      qa: { test_command: 'npm test', runner: { command: 'pnpm test' } },
    })
    expect(out.qa.runner.command).toBe('pnpm test')
  })

  test('normaliza project.default_branch → base_branch', () => {
    const out = normalizeConfig({ project: { default_branch: 'develop' } })
    expect(out.project.base_branch).toBe('develop')
  })

  test('no muta ni falla con entradas no-objeto', () => {
    expect(normalizeConfig(null)).toBe(null)
    expect(normalizeConfig('x')).toBe('x')
    expect(normalizeConfig([1])).toEqual([1])
  })
})

describe('toV2Config (escritura v2)', () => {
  test('elimina los aliases legacy sin tocar v2', () => {
    const out = toV2Config({
      project: { base_branch: 'main', default_branch: 'main' },
      qa: { test_command: 'npm test', runner: { command: 'npm test' } },
    })
    expect(out.project.default_branch).toBeUndefined()
    expect(out.qa.test_command).toBeUndefined()
    expect(out.qa.runner.command).toBe('npm test')
    expect(out.project.base_branch).toBe('main')
  })

  test('no muta el input', () => {
    const input = { qa: { test_command: 'npm test' } }
    toV2Config(input)
    expect(input.qa.test_command).toBe('npm test')
  })
})

describe('stableStringify y configSha256', () => {
  test('es determinista independiente del orden de claves', () => {
    const a = stableStringify({ b: 1, a: 2 })
    const b = stableStringify({ a: 2, b: 1 })
    expect(a).toBe(b)
    expect(configSha256({ b: 1, a: 2 })).toBe(configSha256({ a: 2, b: 1 }))
  })

  test('cambia si cambia un valor', () => {
    expect(configSha256({ a: 1 })).not.toBe(configSha256({ a: 2 }))
  })
})
