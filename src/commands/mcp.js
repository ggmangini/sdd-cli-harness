import chalk from 'chalk'
import fsExtra from 'fs-extra'
import { listMcpServers, listMcpTools, callMcpTool, toolResultText } from '../mcp/broker.js'

const { readFile } = fsExtra

function stripOuterQuotes(text) {
  const raw = String(text ?? '').trim()
  for (const quote of ["'", '"']) {
    if (raw.length >= 2 && raw.startsWith(quote) && raw.endsWith(quote)) {
      return raw.slice(1, -1).trim()
    }
  }
  return raw
}

function argsErrorMessage(err) {
  const shellHint = process.platform === 'win32'
    ? 'En Windows/PowerShell usá --args-file <archivo.json> (recomendado) o pasá JSON con comillas dobles escapadas.'
    : 'Usá --args-file <archivo.json> para JSON complejo.'
  return `--args debe ser JSON válido: ${err.message}. ${shellHint} ` +
    `Ejemplo: harness mcp call <server> <tool> --args-file args.json --json`
}

export async function parseArgsOption(options = {}) {
  if (options.argsFile) {
    const file = String(options.argsFile)
    try {
      const raw = await readFile(file, 'utf8')
      try { return JSON.parse(raw.replace(/^\uFEFF/, '')) } catch (err) {
        throw new Error(`--args-file inválido (${file}): ${err.message}`)
      }
    } catch (err) {
      if (String(err.message).includes('--args-file inválido')) throw err
      throw new Error(`--args-file ilegible (${file}): ${err.message}`)
    }
  }
  if (options.args !== undefined && options.args !== null && String(options.args).trim() !== '') {
    const raw = String(options.args)
    const candidates = [raw]
    const stripped = stripOuterQuotes(raw)
    if (stripped !== raw) candidates.push(stripped)
    let lastErr = null
    for (const candidate of candidates) {
      try { return JSON.parse(candidate) } catch (err) { lastErr = err }
    }
    throw new Error(argsErrorMessage(lastErr))
  }
  return {}
}

async function runCall(server, tool, options, mode) {
  try {
    const args = await parseArgsOption(options)
    const res = await callMcpTool({
      cwd: process.cwd(),
      serverName: server,
      toolName: tool,
      args,
      mode,
    })
    if (options.json) console.log(JSON.stringify(res, null, 2))
    else console.log(toolResultText(res))
    if (res.isError) process.exitCode = 1
  } catch (err) {
    if (options.json) console.log(JSON.stringify({ ok: false, error: err.message }, null, 2))
    else console.log(chalk.red(`\n✗ ${err.message}\n`))
    process.exitCode = 1
  }
}

export async function mcpCommand(action = 'list', server = null, tool = null, options = {}) {
  try {
    if (!action || action === 'list') {
      const servers = await listMcpServers({ cwd: process.cwd() })
      if (options.json) {
        console.log(JSON.stringify(servers, null, 2))
        return
      }
      console.log(chalk.cyan('\n── MCP servers configurados ───────────────────────\n'))
      if (servers.length === 0) {
        console.log(chalk.gray('  (ninguno — declará servidores en harness.config.json → mcp.servers)\n'))
        return
      }
      for (const s of servers) {
        console.log(`  ${s.name} [${s.transport}]  write=${s.allow_write ? 'on' : 'off'}`)
        console.log(chalk.gray(`    allowed: ${s.allowed_tools.join(', ')}`))
        console.log(chalk.gray(`    read-only: ${s.read_only_tools.length ? s.read_only_tools.join(', ') : '(ninguna)'}`))
      }
      console.log()
      return
    }

    if (action === 'tools') {
      const result = await listMcpTools({ cwd: process.cwd(), serverName: server || null })
      if (options.json) {
        console.log(JSON.stringify(result, null, 2))
        return
      }
      const list = Array.isArray(result) ? result : [result]
      for (const entry of list) {
        console.log(chalk.cyan(`\n── MCP tools: ${entry.server} [${entry.transport}] ──\n`))
        if (entry.tools.length === 0) {
          console.log(chalk.gray('  (sin tools)\n'))
          continue
        }
        for (const t of entry.tools) {
          const tag = t.access === 'read' ? chalk.green('read') : t.access === 'blocked' ? chalk.red('blocked') : chalk.yellow('write')
          console.log(`  ${t.name} [${tag}]${t.description ? ` — ${String(t.description).split('\n')[0]}` : ''}`)
        }
        console.log()
      }
      return
    }

    if (action === 'call') {
      if (!server || !tool) throw new Error('Uso: harness mcp call <server> <tool> [--args JSON] [--json]')
      await runCall(server, tool, options, 'read')
      return
    }

    if (action === 'exec') {
      if (!server || !tool) throw new Error('Uso: harness mcp exec <server> <tool> [--args JSON] [--json]')
      await runCall(server, tool, options, 'write')
      return
    }

    throw new Error(`Acción MCP desconocida: ${action} (usa: list | tools | call | exec)`)
  } catch (err) {
    if (options.json) console.log(JSON.stringify({ ok: false, error: err.message }, null, 2))
    else console.log(chalk.red(`\n✗ MCP: ${err.message}\n`))
    process.exitCode = 1
  }
}
