import { readTicketState } from './ticketState.js'

// Recordatorio de handoff cuando el proyecto tiene catálogo MCP disponible o
// servidores MCP caídos por entorno. El catálogo es metadata (sin datos de negocio).
export async function buildMcpCatalogHandoffNote(ticketId, cwd = process.cwd()) {
  const state = await readTicketState(ticketId, cwd).catch(() => null)
  const catalog = state?.environment_preflight?.mcp_catalog
  if (!Array.isArray(catalog) || catalog.length === 0) return ''
  const available = catalog.filter(entry => entry?.ok !== false)
  const unavailable = catalog.filter(entry => entry?.ok === false)
  const lines = []
  if (available.length > 0) {
    const servers = [...new Set(available.map(entry => String(entry?.server ?? '').trim()).filter(Boolean))]
    const detail = servers.length > 0 ? ` (${servers.join(', ')})` : ''
    lines.push(
      `- MCP configurado${detail}: \`progress/${ticketId}/state.json\` → \`environment_preflight.mcp_catalog\` lista las tools read-only disponibles. Si el ticket toca metadata/estado/permisos/integración de ese sistema, verificá con \`harness mcp tools\`/\`harness mcp call\` read-only y registrá evidencia; si no aplica o no está disponible, dejá el motivo/fallback explícito.`
    )
  }
  if (unavailable.length > 0) {
    const names = [...new Set(unavailable.map(entry => String(entry?.server ?? '').trim()).filter(Boolean))]
    lines.push(
      `- MCP no disponible por entorno (servidores: ${names.join(', ') || 'configurados'}): esto NO es un permiso denegado de la sesión de shell/MCP. No asumas que la metadata se puede leer: registrá el motivo/fallback (o Open question) y continuá con los datos disponibles.`
    )
  }
  return lines.length > 0 ? `${lines.join('\n')}\n` : ''
}
