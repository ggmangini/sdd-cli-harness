import chalk from 'chalk'
import { updateTicketState } from '../state/ticketState.js'
import { runEnvironmentPreflight } from './environmentPreflight.js'

// CLI-8: preflight read-only del entorno/MCP al inicio de `start`, antes de
// emitir instrucciones de discovery (y reutilizado en post-discovery cuando ya
// existe discovery.environment). Persiste el resultado en state.json sin
// exponer secretos. Devuelve { ran, ok, blocked, preflight }.
export async function runStartPreflight({
  ticketId,
  harness,
  cwd = process.cwd(),
  discovery = null,
  env = process.env,
} = {}) {
  const rawIntrospection = harness?.qa?.introspection ?? null
  const introspection = rawIntrospection?.enabled === false ? null : rawIntrospection
  const envDecl = discovery?.environment
  const needsEnv = envDecl && typeof envDecl === 'object' && envDecl.not_applicable !== true
  const catalog = Object.keys(harness?.mcp?.servers ?? {}).length > 0 &&
    introspection?.enabled !== false
  if (!needsEnv && !introspection && !catalog) {
    return { ran: false, ok: true, blocked: false, preflight: null }
  }

  const preflight = await runEnvironmentPreflight({
    discovery: discovery ?? { environment: { not_applicable: true } },
    cwd,
    env,
    shell: harness?.qa?.shell ?? 'auto',
    introspection,
    catalog,
    catalogTimeoutMs: introspection?.timeout_ms ?? null,
    maxTools: introspection?.max_tools ?? 100,
    maxSchemaChars: introspection?.max_schema_chars ?? 1500,
  })
  await updateTicketState(ticketId, {
    environment_preflight: {
      status: preflight.ok ? 'ok' : 'blocked',
      checked_at: new Date().toISOString(),
      results: preflight.results,
      missing: preflight.missing,
      unverified: preflight.unverified ?? [],
      mcp_catalog: preflight.mcp_catalog ?? [],
      ...(preflight.skipped ? { skipped: true } : {}),
    },
  }, cwd).catch(() => {})

  if (!preflight.ok) {
    console.log(chalk.yellow(`\n  ⚠ Preflight de entorno bloqueado; faltan o fallan: ${preflight.missing.join(', ')}`))
    for (const item of preflight.results.filter(r => r.ok === false)) {
      console.log(chalk.yellow(
        `    - [${item.kind}] ${item.name}: ${item.status}` +
        (item.how_provided ? ` (how_provided: ${item.how_provided})` : '')
      ))
    }
    console.log(chalk.cyan(`\n  Corrige la fuente declarada o agregá un probe verificable y re-corre: harness start ${ticketId}\n`))
    return { ran: true, ok: false, blocked: true, preflight }
  }

  if ((preflight.unverified ?? []).length > 0) {
    console.log(chalk.yellow(
      `\n  ⚠ Preflight: ${preflight.unverified.length} credencial(es) declarada(s) sin verificación automática ` +
      `(no bloquea): ${preflight.unverified.join(', ')}`
    ))
    for (const item of preflight.results.filter(r => r.status === 'unverified')) {
      console.log(chalk.yellow(
        `    - [${item.kind}] ${item.name}: unverified` +
        (item.how_provided ? ` (how_provided: ${item.how_provided})` : '') +
        ' — declarar `probe` si se requiere validar desde el CLI'
      ))
    }
  }
  console.log(chalk.gray('  [entorno] Preflight read-only OK'))
  return { ran: true, ok: true, blocked: false, preflight }
}
