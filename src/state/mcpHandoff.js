import { readTicketState } from './ticketState.js'

// Recordatorio de handoff cuando el proyecto tiene catálogo MCP disponible en
// el estado del ticket. El catálogo es metadata (sin datos de negocio).
export async function buildMcpCatalogHandoffNote(ticketId, cwd = process.cwd()) {
  const state = await readTicketState(ticketId, cwd).catch(() => null)
  const catalog = state?.environment_preflight?.mcp_catalog
  if (!Array.isArray(catalog) || catalog.length === 0) return ''
  const servers = [...new Set(catalog.map(entry => String(entry?.server ?? '').trim()).filter(Boolean))]
  const detail = servers.length > 0 ? ` (${servers.join(', ')})` : ''
  return `- MCP configurado${detail}: \`progress/${ticketId}/state.json\` → \`environment_preflight.mcp_catalog\` lista las tools read-only disponibles. Si el ticket toca metadata/estado/permisos/integración de ese sistema, verificá con \`harness mcp tools\`/\`harness mcp call\` read-only y registrá evidencia; si no aplica o no está disponible, dejá el motivo/fallback explícito.\n`
}
