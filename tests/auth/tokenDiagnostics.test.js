import {
  analyzeToken,
  describeTokenStatus,
  classifyAuthFailure,
  describeAuthReason,
  tokenExpiryWarning,
  TOKEN_STATUS,
} from '../../src/auth/tokenDiagnostics.js'

function jwt(payload) {
  const enc = value => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${enc({ alg: 'none', typ: 'JWT' })}.${enc(payload)}.sig`
}

const NOW = Date.parse('2026-01-01T12:00:00Z')

describe('diagnóstico de tokens', () => {
  test('ausente y opaco no se confunden con expirado', () => {
    expect(analyzeToken('').status).toBe(TOKEN_STATUS.MISSING)
    expect(analyzeToken(null).present).toBe(false)
    const opaque = analyzeToken('ATATT3xFfGF0-opaco', { now: NOW })
    expect(opaque).toMatchObject({ present: true, format: 'opaque', status: TOKEN_STATUS.OPAQUE })
  })

  test('JWT vigente, por expirar y expirado', () => {
    const nowSec = Math.floor(NOW / 1000)
    expect(analyzeToken(jwt({ exp: nowSec + 3600 }), { now: NOW }).status).toBe(TOKEN_STATUS.VALID)
    expect(analyzeToken(jwt({ exp: nowSec + 120 }), { now: NOW }).status).toBe(TOKEN_STATUS.EXPIRING)
    expect(analyzeToken(jwt({ exp: nowSec - 60 }), { now: NOW }).status).toBe(TOKEN_STATUS.EXPIRED)
  })

  test('JWT sin exp o malformado queda unknown, sin bloquear', () => {
    expect(analyzeToken(jwt({ sub: 'x' }), { now: NOW }).status).toBe(TOKEN_STATUS.UNKNOWN)
    expect(analyzeToken('a.b.c', { now: NOW }).status).toBe(TOKEN_STATUS.UNKNOWN)
  })

  test('los textos no exponen el valor del token', () => {
    const secret = jwt({ exp: Math.floor(NOW / 1000) - 60 })
    const text = describeTokenStatus(analyzeToken(secret, { now: NOW }))
    expect(text).toContain('expirado')
    expect(text).not.toContain(secret)
    expect(text).not.toContain(secret.split('.')[1])
  })

  test('aviso pre-run solo para JWT expirado o por expirar', () => {
    const nowSec = Math.floor(NOW / 1000)
    const expired = tokenExpiryWarning('Token Jira', analyzeToken(jwt({ exp: nowSec - 60 }), { now: NOW }))
    const expiring = tokenExpiryWarning('Token QA', analyzeToken(jwt({ exp: nowSec + 60 }), { now: NOW }))
    expect(expired).toContain('expirado')
    expect(expiring).toContain('auth_failed')
    expect(tokenExpiryWarning('Token Jira', analyzeToken('opaco', { now: NOW }))).toBeNull()
    expect(tokenExpiryWarning('Token Jira', analyzeToken('', { now: NOW }))).toBeNull()
    expect(tokenExpiryWarning('Token Jira', analyzeToken(jwt({ exp: nowSec + 3600 }), { now: NOW }))).toBeNull()
  })

  test('clasifica ausente, expirado e inválido a partir de la salida', () => {
    expect(classifyAuthFailure('Error: missing token for Jira')).toMatchObject({
      kind: 'auth_failed', auth: true, reason: 'missing',
    })
    expect(classifyAuthFailure('401 Unauthorized: token has expired')).toMatchObject({
      kind: 'auth_failed', auth: true, reason: 'expired',
    })
    expect(classifyAuthFailure('HTTP 401 Unauthorized')).toMatchObject({
      kind: 'auth_failed', auth: true, reason: 'invalid',
    })
    expect(classifyAuthFailure('ECONNREFUSED 127.0.0.1:5432')).toBeNull()
    expect(describeAuthReason('missing')).toContain('token ausente')
    expect(describeAuthReason('expired')).toContain('expirado')
    const messages = ['missing', 'expired', 'invalid'].map(describeAuthReason)
    expect(new Set(messages).size).toBe(3)
  })
})
