// Sobre JSON estable para agentes (M27.2) y exit codes (M28.2).

export const EXIT_CODES = Object.freeze({
  OK: 0,
  FAIL: 1,
  PENDING: 2,
  HUMAN: 3,
  EXTERNAL: 4,
  MIGRATION: 5,
})

export function jsonEnvelope(command, { ok = true, exit = EXIT_CODES.OK, data = {}, warnings = [], errors = [] } = {}) {
  return JSON.stringify({ ok, command, exit, data, warnings, errors }, null, 2)
}

export function jsonError(command, code, message, exit = EXIT_CODES.FAIL) {
  return JSON.stringify({ ok: false, command, exit, error: { code, message } }, null, 2)
}
