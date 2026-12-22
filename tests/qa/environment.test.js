import { resolveQaEnvironment, describeQaEnvironment } from '../../src/qa/environment.js'

describe('qa.environment', () => {
  test('lee la configuración del proyecto', () => {
    const qa = resolveQaEnvironment({
      qa: { environment: { container: 'db-1', database: 'app', schema: 'public' } },
    }, {})
    expect(qa.container).toBe('db-1')
    expect(qa.database).toBe('app')
    expect(qa.schema).toBe('public')
    expect(qa.token_env).toBe('')
  })

  test('cae a variables de entorno si falta config', () => {
    const qa = resolveQaEnvironment({}, {
      HARNESS_QA_CONTAINER: 'db-env',
      HARNESS_QA_API_URL: 'http://localhost:3100',
      HARNESS_QA_TOKEN_ENV: 'MY_TOKEN',
    })
    expect(qa.container).toBe('db-env')
    expect(qa.api_url).toBe('http://localhost:3100')
    expect(qa.token_env).toBe('MY_TOKEN')
  })

  test('soporta múltiples credenciales declaradas sin forzar un solo token_env', async () => {
    const { resolveQaEnvironmentMulti } = await import('../../src/qa/environment.js')
    const resolved = resolveQaEnvironmentMulti({
      config: { qa: { environment: { credentials: [{ name: 'TOKEN_A' }, { name: 'TOKEN_B', required: false }] } } },
      env: {},
    })
    expect(resolved.values.token_env).toBe('')
    expect(resolved.values.credentials.map(c => c.name)).toEqual(['TOKEN_A', 'TOKEN_B'])
  })

  test('describe el entorno sin secretos', () => {
    const text = describeQaEnvironment({ qa: { environment: { database: 'app', token_env: 'MY_TOKEN' } } }, {})
    expect(text).toContain('database=app')
    expect(text).toContain('token_env=MY_TOKEN')
    expect(text).not.toContain('secret')
  })
})
