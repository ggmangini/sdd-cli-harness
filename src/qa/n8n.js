import chalk from 'chalk'

export function createN8nClient(n8nConfig) {
  const { url, api_key } = n8nConfig
  const headers = { 'X-N8N-API-KEY': api_key, 'Content-Type': 'application/json' }
  // Sin check de r.ok, un 4xx/5xx (key inválida, workflow inexistente) se
  // trataba como éxito. Ahora falla claro con status + detalle.
  const req = async (path, opts = {}) => {
    const r = await fetch(`${url}/api/v1${path}`, { headers, ...opts })
    const text = await r.text()
    let data = null
    try { data = text ? JSON.parse(text) : null } catch { /* cuerpo no-JSON */ }
    if (!r.ok) {
      const detail = data?.message ?? text.slice(0, 200)
      throw new Error(`n8n ${opts.method ?? 'GET'} ${path} → ${r.status}: ${detail}`)
    }
    return data
  }

  return {
    getWorkflow:        (id)     => req(`/workflows/${id}`),
    activateWorkflow:   (id)     => req(`/workflows/${id}/activate`, { method: 'POST' }),
    deactivateWorkflow: (id)     => req(`/workflows/${id}/deactivate`, { method: 'POST' }),
    listExecutions:     (wfId)   => req(`/executions?workflowId=${wfId}&limit=1`),
    getExecution:       (execId) => req(`/executions/${execId}`),
  }
}

export async function testWorkflow(workflowId, testPayload = {}, mcp) {
  if (!mcp?.n8n?.url || !mcp?.n8n?.api_key) {
    throw new Error('n8n no configurado en mcp.config.json')
  }
  const client = createN8nClient(mcp.n8n)

  // Baseline: la API pública no tiene "ejecutar workflow" — solo podemos
  // observar ejecuciones NUEVAS. Sin baseline se evaluaba cualquier ejecución
  // vieja ajena a esta prueba (falsos positivos/negativos).
  const before = await client.listExecutions(workflowId).catch(() => null)
  const seenIds = new Set((before?.data ?? []).map(e => e.id))

  // Estado previo: desactivar al final un workflow que estaba ACTIVO en prod
  // lo dejaría apagado hasta el merge. Solo restaurar lo que cambiamos.
  const wfBefore = await client.getWorkflow(workflowId).catch(() => null)
  const wasActive = wfBefore?.active === true

  await client.activateWorkflow(workflowId)
  console.log(chalk.gray(`  [n8n] Workflow ${workflowId} activado para prueba`))

  // Poll hasta 60s por una ejecución nueva y TERMINADA (workflows manuales/
  // schedule pueden no dispararse solos — eso es "no concluyente", no un fallo).
  const PENDING = new Set(['running', 'waiting', 'new'])
  let fresh = null
  for (let waited = 0; waited < 60_000; waited += 10_000) {
    await new Promise(r => setTimeout(r, 10_000))
    const execs = await client.listExecutions(workflowId).catch(() => null)
    const unseen = (execs?.data ?? []).filter(e => !seenIds.has(e.id))
    fresh = unseen.find(e => !PENDING.has(e.status)) ?? null
    if (fresh) break // terminada (success/error/...) — evaluar
    // Sin unseen, o todas aún corriendo → seguir esperando
  }

  if (!wasActive) {
    await client.deactivateWorkflow(workflowId).catch(() => {})
    console.log(chalk.gray(`  [n8n] Workflow ${workflowId} desactivado (restaurado)`))
  } else {
    console.log(chalk.gray(`  [n8n] Workflow ${workflowId} ya estaba activo — se deja activo`))
  }

  if (!fresh) {
    console.log(chalk.yellow(`  [n8n] ${workflowId}: sin ejecuciones nuevas en 60s — validación manual requerida`))
    return { workflowId, passed: false, triggered: false, executionId: null, status: 'not-triggered' }
  }

  const passed = fresh.status === 'success' || fresh.finished === true
  return { workflowId, passed, triggered: true, executionId: fresh.id, status: fresh.status ?? 'unknown' }
}

export async function activateWorkflowPermanently(workflowId, mcp) {
  if (!mcp?.n8n?.url || !mcp?.n8n?.api_key) {
    throw new Error('n8n no configurado en mcp.config.json')
  }
  const client = createN8nClient(mcp.n8n)
  await client.activateWorkflow(workflowId)
  console.log(chalk.green(`  ✓ Workflow ${workflowId} activado en producción`))
}
