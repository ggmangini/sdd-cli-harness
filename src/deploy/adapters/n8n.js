import { activateWorkflowPermanently } from '../../qa/n8n.js'

export async function deploy(target, env, cwd, mcp) {
  const wfs = target.workflows ?? []
  if (!wfs.length) throw new Error(`Target "${target.name}" (n8n) sin workflows: nada que activar`)
  if (!mcp.n8n?.url || !mcp.n8n?.api_key) throw new Error('Falta mcp.n8n.url/api_key para deploy n8n')
  for (const wfId of wfs) {
    await activateWorkflowPermanently(wfId, mcp)
  }
}
// Sin rollback para n8n — gestionar workflows desde la UI de n8n
