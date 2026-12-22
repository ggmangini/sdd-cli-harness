import { isTransientError, retryTransient } from '../../src/utils/retry.js'

describe('retryTransient', () => {
  test('reintenta solo errores transitorios y termina bien', async () => {
    let calls = 0
    const result = await retryTransient(async () => {
      calls++
      if (calls === 1) {
        const err = new Error('socket hang up')
        err.code = 'ECONNRESET'
        throw err
      }
      return 'ok'
    }, { attempts: 2, delayMs: 0 })
    expect(result).toBe('ok')
    expect(calls).toBe(2)
  })

  test('no reintenta errores locales', async () => {
    let calls = 0
    await expect(retryTransient(async () => {
      calls++
      throw new Error('untracked working tree files would be overwritten')
    }, { attempts: 3, delayMs: 0 })).rejects.toThrow(/untracked/)
    expect(calls).toBe(1)
  })

  test('clasifica códigos y mensajes transitorios', () => {
    expect(isTransientError({ code: 'ETIMEDOUT' })).toBe(true)
    expect(isTransientError({ message: 'HTTP 503 Service Unavailable' })).toBe(true)
    expect(isTransientError({ message: 'permission denied' })).toBe(false)
  })
})
