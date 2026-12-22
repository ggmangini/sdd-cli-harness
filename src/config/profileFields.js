// Registro de campos de perfil (sección 18). Fuente única para:
// - validar que una propuesta de agente referencia un campo conocido (18.6);
// - la allowlist de override por ticket/test (18.3);
// - los flags de seguridad que no se pueden degradar por override.

export const PROFILE_FIELDS = Object.freeze({
  // ── runner ─────────────────────────────────────────────────────────────
  'qa.runner.command':        { ticketOverridable: false, localAllowed: false, security: false },
  'qa.runner.timeout_ms':     { ticketOverridable: true,  localAllowed: true,  security: false },
  'qa.runner.result_file':    { ticketOverridable: false, localAllowed: false, security: false },
  'qa.runner.result_format':  { ticketOverridable: false, localAllowed: false, security: false },
  'qa.runner.select.by_name': { ticketOverridable: true,  localAllowed: false, security: false },
  'qa.runner.select.by_file': { ticketOverridable: true,  localAllowed: false, security: false },
  // ── entorno QA ─────────────────────────────────────────────────────────
  'qa.environment.container': { ticketOverridable: false, localAllowed: true,  security: false },
  'qa.environment.database':  { ticketOverridable: false, localAllowed: true,  security: false },
  'qa.environment.schema':    { ticketOverridable: false, localAllowed: true,  security: false },
  'qa.environment.api_url':   { ticketOverridable: false, localAllowed: true,  security: false },
  'qa.environment.token_env': { ticketOverridable: false, localAllowed: true,  security: true },
  'qa.environment.service':   { ticketOverridable: false, localAllowed: true,  security: false },
  'qa.default_environment':   { ticketOverridable: false, localAllowed: true,  security: false },
  // ── impacto ────────────────────────────────────────────────────────────
  'qa.impact.mode':                    { ticketOverridable: true,  localAllowed: false, security: false },
  'qa.impact.select.by_name':          { ticketOverridable: true,  localAllowed: false, security: false },
  'qa.impact.select.by_file':          { ticketOverridable: true,  localAllowed: false, security: false },
  'qa.impact.coverage_file':           { ticketOverridable: true,  localAllowed: false, security: false },
  'qa.impact.include_ticket_artifacts':{ ticketOverridable: false, localAllowed: false, security: false },
  'qa.quality_reuse':                  { ticketOverridable: false, localAllowed: false, security: false },
  // ── Graphify ───────────────────────────────────────────────────────────
  'graphify.enabled':                   { ticketOverridable: false, localAllowed: false, security: false },
  'graphify.ensure_on_start':           { ticketOverridable: false, localAllowed: false, security: false },
  'graphify.context.min_similarity':    { ticketOverridable: false, localAllowed: false, security: false },
  'graphify.context.context_window_tokens': { ticketOverridable: false, localAllowed: false, security: false },
  'graphify.context.max_context_fraction':  { ticketOverridable: false, localAllowed: false, security: false },
  // ── cierre ─────────────────────────────────────────────────────────────
  'closure.require_remote':     { ticketOverridable: false, localAllowed: false, security: true },
  'closure.require_tag':        { ticketOverridable: false, localAllowed: false, security: true },
  'closure.require_jira_done':  { ticketOverridable: false, localAllowed: false, security: true },
  // ── frontera source/no-source ──────────────────────────────────────────
  'project.source_paths':       { ticketOverridable: false, localAllowed: false, security: true },
  'project.source_exceptions':  { ticketOverridable: false, localAllowed: false, security: true },
  'project.non_source_paths':   { ticketOverridable: false, localAllowed: false, security: true },
})

export function isKnownField(field) {
  return Object.prototype.hasOwnProperty.call(PROFILE_FIELDS, field)
}

export function fieldMeta(field) {
  return PROFILE_FIELDS[field] ?? null
}

export function isTicketOverridable(field) {
  return PROFILE_FIELDS[field]?.ticketOverridable === true
}

export function isSecurityField(field) {
  return PROFILE_FIELDS[field]?.security === true
}

// Valores de `mode` admitidos en una entrada de perfil (18.2).
export const PROFILE_MODES = Object.freeze([
  'detected', 'measured', 'auto', 'override', 'ambiguous', 'fallback',
])
