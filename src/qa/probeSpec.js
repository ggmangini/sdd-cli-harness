// Validación genérica de probes declarativos (healthcheck de servicios).
// No asume plataforma/tecnología: solo exige una forma ejecutable y sin
// placeholders de plantilla.

const PLACEHOLDER_RE = /<[^>\n]+>/

export function validateHealthcheckSpec(spec) {
  const errors = []
  if (spec === undefined || spec === null || spec === '') {
    return { ok: true, errors, kind: null }
  }
  if (typeof spec === 'string') {
    const cmd = spec.trim()
    if (!cmd) return { ok: false, errors: ['healthcheck vacío'], kind: 'command' }
    if (PLACEHOLDER_RE.test(cmd)) {
      errors.push(`healthcheck contiene placeholder sin resolver: "${cmd}"`)
    }
    if (cmd.includes('\n')) errors.push('healthcheck debe ser un comando de una sola línea no interactivo')
    return { ok: errors.length === 0, errors, kind: 'command' }
  }
  if (typeof spec !== 'object' || Array.isArray(spec)) {
    return { ok: false, errors: ['healthcheck debe ser string (comando) u objeto { kind, ... }'], kind: null }
  }
  const kind = spec.kind
  if (kind === 'mcp') {
    if (!String(spec.server ?? '').trim()) errors.push('healthcheck.kind=mcp requiere "server"')
    if (!String(spec.tool ?? '').trim()) errors.push('healthcheck.kind=mcp requiere "tool"')
    if (spec.args !== undefined && (typeof spec.args !== 'object' || spec.args === null || Array.isArray(spec.args))) {
      errors.push('healthcheck.args de mcp debe ser un objeto')
    }
    return { ok: errors.length === 0, errors, kind: 'mcp' }
  }
  if (kind === 'command') {
    const cmd = String(spec.command ?? '').trim()
    if (!cmd) errors.push('healthcheck.kind=command requiere "command"')
    else {
      if (PLACEHOLDER_RE.test(cmd)) errors.push(`healthcheck.command contiene placeholder sin resolver: "${cmd}"`)
      if (cmd.includes('\n')) errors.push('healthcheck.command debe ser un comando de una sola línea no interactivo')
    }
    if (spec.timeout_ms !== undefined && (!Number.isInteger(Number(spec.timeout_ms)) || Number(spec.timeout_ms) <= 0)) {
      errors.push('healthcheck.timeout_ms debe ser entero positivo')
    }
    return { ok: errors.length === 0, errors, kind: 'command' }
  }
  errors.push('healthcheck.kind debe ser "command" o "mcp"')
  return { ok: false, errors, kind: null }
}
