import { classifyFailure, FAILURE_KINDS } from '../../src/runtime/classify.js'

describe('clasificación de fallos de ejecución', () => {
  test('timeouts y colas son infraestructura, no test_failed', () => {
    expect(classifyFailure({ queueTimedOut: true }).kind).toBe(FAILURE_KINDS.TOOL_QUEUE_TIMEOUT)
    expect(classifyFailure({ stalled: true }).kind).toBe(FAILURE_KINDS.TOOL_STALLED)
    expect(classifyFailure({ timedOut: true }).kind).toBe(FAILURE_KINDS.TOOL_TIMEOUT)
    expect(classifyFailure({ code: 124 }).kind).toBe(FAILURE_KINDS.TOOL_TIMEOUT)
  })

  test('entorno ausente se marca environment_blocked', () => {
    expect(classifyFailure({ code: 1, output: 'ECONNREFUSED 127.0.0.1:5432' }).kind)
      .toBe(FAILURE_KINDS.ENVIRONMENT_BLOCKED)
    expect(classifyFailure({ code: 127, output: 'command not found' }).environmentBlocked).toBe(true)
    expect(classifyFailure({ code: 1, output: 'container twenty-db-1 is not running' }).environmentBlocked).toBe(true)
  })

  test('auth se separa de environment_blocked y no lanza agente', () => {
    expect(classifyFailure({ code: 1, output: '401 Unauthorized' })).toMatchObject({
      kind: FAILURE_KINDS.AUTH_FAILED,
      auth: true,
      environmentBlocked: true,
      infra: true,
      reason: 'invalid',
    })
    expect(classifyFailure({ code: 1, output: 'missing token' }).reason).toBe('missing')
    expect(classifyFailure({ code: 1, output: 'token has expired' }).reason).toBe('expired')
    const env = classifyFailure({ code: 1, output: 'ECONNREFUSED 127.0.0.1:5432' })
    expect(env.kind).toBe(FAILURE_KINDS.ENVIRONMENT_BLOCKED)
    expect(env.auth).toBe(false)
  })

  test('un fallo funcional sigue siendo test_failed', () => {
    const result = classifyFailure({ code: 1, output: 'expected 1 got 2' })
    expect(result.kind).toBe(FAILURE_KINDS.TEST_FAILED)
    expect(result.environmentBlocked).toBe(false)
    expect(result.infra).toBe(false)
  })

  test('exit 0 es ok', () => {
    expect(classifyFailure({ code: 0, output: 'ok' }).kind).toBe(FAILURE_KINDS.OK)
  })
})
