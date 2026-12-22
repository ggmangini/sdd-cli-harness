import {
  resolveQaEnvironmentMulti,
  validateQaEnvironment,
  environmentFingerprint,
} from '../../src/qa/environment.js'

describe('resolveQaEnvironmentMulti (M21.2)', () => {
  test('usa el entorno plano', () => {
    const r = resolveQaEnvironmentMulti({
      config: { qa: { environment: { container: 'app', api_url: 'http://localhost:3000' } } },
      env: {},
    })
    expect(r.values.container).toBe('app')
    expect(r.values.api_url).toBe('http://localhost:3000')
    expect(r.source).toBe('flat')
  })

  test('multi-entorno hereda del plano y sobreescribe lo declarado', () => {
    const r = resolveQaEnvironmentMulti({
      config: {
        qa: {
          environment: { container: 'app', api_url: 'http://localhost:3000' },
          environments: { ci: { api_url: 'http://api:3000' } },
          default_environment: 'local',
        },
      },
      envName: 'ci',
      env: {},
    })
    expect(r.environment).toBe('ci')
    expect(r.values.container).toBe('app') // heredado
    expect(r.values.api_url).toBe('http://api:3000') // sobreescrito
    expect(r.source).toBe('environment:ci')
  })

  test('HARNESS_QA_ENV selecciona el entorno', () => {
    const r = resolveQaEnvironmentMulti({
      config: { qa: { environments: { ci: { container: 'ci-app' } }, default_environment: 'local' } },
      env: { HARNESS_QA_ENV: 'ci' },
    })
    expect(r.values.container).toBe('ci-app')
  })

  test('default_environment cuando no hay envName', () => {
    const r = resolveQaEnvironmentMulti({
      config: { qa: { environments: { local: { container: 'local-app' }, ci: { container: 'ci-app' } }, default_environment: 'local' } },
      env: {},
    })
    expect(r.values.container).toBe('local-app')
  })
})

describe('validateQaEnvironment (M21.3)', () => {
  test('URL válida y token_env como nombre', () => {
    expect(validateQaEnvironment({ api_url: 'http://x:3000', token_env: 'HARNESS_API_TOKEN' }).errors).toEqual([])
  })

  test('URL inválida', () => {
    expect(validateQaEnvironment({ api_url: 'ftp://x' }).errors.join(' ')).toMatch(/api_url/)
  })

  test('token_env inválido', () => {
    expect(validateQaEnvironment({ token_env: 'mal nombre' }).errors.join(' ')).toMatch(/token_env/)
  })

  test('schema con cadena de conexión rechazado', () => {
    expect(validateQaEnvironment({ schema: 'postgres://u:p@h/db' }).errors.join(' ')).toMatch(/schema/)
  })

  test('detecta posible secreto en campo no *_env', () => {
    expect(validateQaEnvironment({ container: 'password=secret' }).errors.join(' ')).toMatch(/secreto/)
  })

  test('environmentFingerprint cambia con el entorno y no guarda secretos', () => {
    const base = environmentFingerprint({
      config: { qa: { environment: { container: 'app', token_env: 'TOKEN_A' }, shell: 'bash' } },
      env: {},
    })
    const same = environmentFingerprint({
      config: { qa: { environment: { container: 'app', token_env: 'TOKEN_A' }, shell: 'bash' } },
      env: {},
    })
    const changed = environmentFingerprint({
      config: { qa: { environment: { container: 'other', token_env: 'TOKEN_A' }, shell: 'bash' } },
      env: {},
    })
    expect(same.hash).toBe(base.hash)
    expect(changed.hash).not.toBe(base.hash)
    expect(JSON.stringify(base.payload)).not.toContain('secret')
  })
})
