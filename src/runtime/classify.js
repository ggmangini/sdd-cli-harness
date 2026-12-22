import { classifyAuthFailure } from '../auth/tokenDiagnostics.js'

export const FAILURE_KINDS = {
  OK: 'ok',
  TEST_FAILED: 'test_failed',
  TOOL_TIMEOUT: 'tool_timeout',
  TOOL_QUEUE_TIMEOUT: 'tool_queue_timeout',
  TOOL_STALLED: 'tool_stalled',
  ENVIRONMENT_BLOCKED: 'environment_blocked',
  AUTH_FAILED: 'auth_failed',
}

const ENV_RE = /(ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|connection refused|could not connect|could not be found|no such container|container .* is not running|is not running|database .* does not exist|no such database|missing token|token .*required|unauthorized|forbidden|401|403|503|service unavailable|docker daemon|ollama .*not running)/i

// Clasifica el fallo sin lanzar agentes de corrección por infraestructura.
export function classifyFailure({
  code = 0,
  output = '',
  outcome = null,
  timedOut = false,
  stalled = false,
  queueTimedOut = false,
} = {}) {
  if (queueTimedOut || outcome === 'queue_timeout') {
    return { kind: FAILURE_KINDS.TOOL_QUEUE_TIMEOUT, environmentBlocked: false, infra: true, auth: false }
  }
  if (stalled || outcome === 'stalled') {
    return { kind: FAILURE_KINDS.TOOL_STALLED, environmentBlocked: false, infra: true, auth: false }
  }
  if (timedOut || code === 124 || outcome === 'timeout') {
    return { kind: FAILURE_KINDS.TOOL_TIMEOUT, environmentBlocked: false, infra: true, auth: false }
  }
  if (code === 0 && !output) {
    return { kind: FAILURE_KINDS.OK, environmentBlocked: false, infra: false, auth: false }
  }
  // Auth es infraestructura: no se arregla con un agente de producto, pero
  // necesita un mensaje distinto de "contenedor/DB caídos".
  const authFailure = classifyAuthFailure(output)
  if (authFailure) {
    return {
      kind: FAILURE_KINDS.AUTH_FAILED,
      environmentBlocked: true,
      infra: true,
      auth: true,
      reason: authFailure.reason,
    }
  }
  if (code === 127 || ENV_RE.test(String(output ?? ''))) {
    return { kind: FAILURE_KINDS.ENVIRONMENT_BLOCKED, environmentBlocked: true, infra: true, auth: false }
  }
  return {
    kind: code === 0 ? FAILURE_KINDS.OK : FAILURE_KINDS.TEST_FAILED,
    environmentBlocked: false,
    infra: false,
    auth: false,
  }
}
