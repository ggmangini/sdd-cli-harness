// Reintento acotado SOLO para errores transitorios de integraciones externas.
// Nunca para bloqueos locales (checkout, permisos, JSON inválido): esos no
// mejoran reintentando y solo alargan el fallo.
export function isTransientError(err) {
  const code = String(err?.code ?? '').toUpperCase()
  const message = String(err?.message ?? '').toLowerCase()
  if (['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ENOTFOUND', 'ECONNREFUSED'].includes(code)) return true
  if (/\b(429|500|502|503|504)\b/.test(message)) return true
  if (/(timeout|timed out|rate limit|temporary|try again)/i.test(message)) return true
  return false
}

export async function retryTransient(fn, { attempts = 2, delayMs = 500 } = {}) {
  let lastError
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn(attempt)
    } catch (err) {
      lastError = err
      if (attempt >= attempts || !isTransientError(err)) throw err
      if (delayMs > 0) await new Promise(resolve => setTimeout(resolve, delayMs))
    }
  }
  throw lastError
}
