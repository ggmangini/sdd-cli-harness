// Diagnóstico de tokens sin exponer el valor ni validar firmas. Un token
// opaco (API token clásico) es válido por presencia: no se puede decodificar.
const JWT_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/
const DEFAULT_WARN_BEFORE_MS = 5 * 60 * 1000

export const TOKEN_STATUS = Object.freeze({
  MISSING: 'missing',
  OPAQUE: 'opaque',
  VALID: 'valid',
  EXPIRING: 'expiring',
  EXPIRED: 'expired',
  UNKNOWN: 'unknown',
})

function decodeJwtPayload(token) {
  const part = String(token).split('.')[1] ?? ''
  const padded = part.replace(/-/g, '+').replace(/_/g, '/')
    .padEnd(Math.ceil(part.length / 4) * 4, '=')
  return JSON.parse(Buffer.from(padded, 'base64').toString('utf8'))
}

export function analyzeToken(token, { now = Date.now(), warnBeforeMs = DEFAULT_WARN_BEFORE_MS } = {}) {
  const value = String(token ?? '').trim()
  if (!value) {
    return {
      present: false, format: 'missing', status: TOKEN_STATUS.MISSING,
      expiresAt: null, expiresInMs: null,
    }
  }
  if (!JWT_RE.test(value)) {
    return {
      present: true, format: 'opaque', status: TOKEN_STATUS.OPAQUE,
      expiresAt: null, expiresInMs: null,
    }
  }
  let payload
  try {
    payload = decodeJwtPayload(value)
  } catch {
    return {
      present: true, format: 'jwt', status: TOKEN_STATUS.UNKNOWN,
      expiresAt: null, expiresInMs: null,
    }
  }
  const exp = Number(payload?.exp)
  if (!Number.isFinite(exp) || exp <= 0) {
    return {
      present: true, format: 'jwt', status: TOKEN_STATUS.UNKNOWN,
      expiresAt: null, expiresInMs: null,
    }
  }
  const expiresAt = exp * 1000
  const expiresInMs = expiresAt - now
  const status = expiresInMs <= 0
    ? TOKEN_STATUS.EXPIRED
    : expiresInMs <= Math.max(0, Number(warnBeforeMs) || 0)
      ? TOKEN_STATUS.EXPIRING
      : TOKEN_STATUS.VALID
  return { present: true, format: 'jwt', status, expiresAt, expiresInMs }
}

function formatDuration(ms) {
  const totalMinutes = Math.max(0, Math.ceil(ms / 60000))
  if (totalMinutes < 60) return `${totalMinutes} min`
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  return minutes > 0 ? `${hours} h ${minutes} min` : `${hours} h`
}

// Texto apto para consola/doctor: nunca incluye el token.
export function describeTokenStatus(analysis = {}) {
  switch (analysis.status) {
    case TOKEN_STATUS.MISSING:
      return 'ausente'
    case TOKEN_STATUS.OPAQUE:
      return 'configurado (formato opaco; no se decodifica)'
    case TOKEN_STATUS.VALID:
      return `JWT válido (expira en ${formatDuration(analysis.expiresInMs)})`
    case TOKEN_STATUS.EXPIRING:
      return `JWT por expirar (expira en ${formatDuration(analysis.expiresInMs)})`
    case TOKEN_STATUS.EXPIRED:
      return `JWT expirado (expiró hace ${formatDuration(Math.abs(analysis.expiresInMs ?? 0))})`
    default:
      return 'formato JWT sin `exp` utilizable; no se valida'
  }
}

// Aviso breve para preflight/gate: null si el token no es JWT o está vigente.
export function tokenExpiryWarning(label, analysis = {}) {
  const name = String(label ?? 'token')
  if (analysis.status === TOKEN_STATUS.EXPIRED) {
    return `${name} ${describeTokenStatus(analysis)}; renueva el token antes de correr el gate.`
  }
  if (analysis.status === TOKEN_STATUS.EXPIRING) {
    return `${name} ${describeTokenStatus(analysis)}; si expira durante la corrida, el gate fallará como auth_failed.`
  }
  return null
}

const AUTH_MISSING_RE = /(missing\s+(api\s+)?token|token\s+(?:is\s+)?(?:missing|required|not\s+set|absent|not\s+configured)|no\s+(?:api\s+)?token|missing\s+credentials?|token\s+ausente|falta\s+(?:el\s+)?token)/i
const AUTH_EXPIRED_RE = /(token\s+(?:has\s+)?expired|expired\s+token|jwt\s+expired|token\s+caducad[oa]|token\s+expirad[oa])/i
const AUTH_INVALID_RE = /(\b401\b|unauthorized|invalid\s+(?:api\s+)?token|invalid\s+credentials?|authentication\s+failed|auth(?:entication)?\s+error|not\s+authenticated|invalid_grant|\b403\b|forbidden)/i

// Devuelve la causa de auth si la salida la declara; null si es otro fallo.
// No inspecciona valores de token, solo el texto del error.
export function classifyAuthFailure(output = '') {
  const text = String(output ?? '')
  if (!text) return null
  const reason = AUTH_MISSING_RE.test(text)
    ? 'missing'
    : AUTH_EXPIRED_RE.test(text)
      ? 'expired'
      : AUTH_INVALID_RE.test(text)
        ? 'invalid'
        : null
  return reason ? { kind: 'auth_failed', auth: true, reason } : null
}

export function describeAuthReason(reason) {
  switch (reason) {
    case 'missing':
      return 'token ausente: define el token en mcp.config.json o en la variable de entorno configurada'
    case 'expired':
      return 'token expirado: genera uno nuevo y vuelve a correr'
    default:
      return 'credenciales rechazadas (401/403): revisa token, permisos y vigencia'
  }
}
