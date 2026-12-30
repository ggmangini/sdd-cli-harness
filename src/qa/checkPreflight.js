import { parse } from '@babel/parser'
import { spawnSync } from 'child_process'
import { readFileSync } from 'fs'
import { join } from 'path'

// Aridad máxima del helper `gate(...)` usado por los checks SQL del proyecto.
// Un `gate()` con más argumentos terminó generando `42703 column "undefined"`.
export const MAX_GATE_ARGS = 3

const INLINE_NODE_RE = /^\s*(?:node|node\.exe)\s+(?:-e|--eval)\s+([\s\S]+)$/i
const NODE_FILE_RE = /^\s*(?:node|node\.exe)\s+(?:"([^"]+)"|'([^']+)'|([^\s-][^\s]*))\s*$/i
const SHELL_SCRIPT_RE = /^\s*(?:bash|sh|zsh|dash)\s+-c\s+(["'])([\s\S]*)\1\s*$/i
const POWERSHELL_SCRIPT_RE = /^\s*(?:pwsh|powershell)(?:\.exe)?\s+(?:-Command|-c)\s+([\s\S]+)$/i
const CMD_SCRIPT_RE = /^\s*(?:cmd|cmd\.exe)\s+\/[cC]\s+([\s\S]+)$/i
const SQL_COMMAND_RE = /^\s*(?:psql|mysql|sqlite3?)\b/i
const SQL_SCRIPT_RE = /(?:^|\s)(?:-c|-e)\s+(["'])([\s\S]*)\1(?:\s|$)/i
const PS_PARSE_SCRIPT = `$code = [Console]::In.ReadToEnd()
$tokens = $null; $errors = $null
[System.Management.Automation.Language.Parser]::ParseInput($code, [ref]$tokens, [ref]$errors) | Out-Null
if ($errors.Count -gt 0) { $errors | ForEach-Object { Write-Output $_.Message }; exit 1 }`
const SKIP_KEYS = new Set([
  'loc', 'start', 'end', 'range', 'extra',
  'leadingComments', 'trailingComments', 'innerComments',
])

function walk(node, visit) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit)
    return
  }
  if (typeof node.type === 'string') visit(node)
  for (const key of Object.keys(node)) {
    if (SKIP_KEYS.has(key)) continue
    const value = node[key]
    if (value && typeof value === 'object') walk(value, visit)
  }
}

function firstLine(text) {
  return String(text ?? '').split('\n')[0].trim()
}

// Extrae el script de `node -e "..."` / `node --eval '...'`. Si el comando es
// compuesto o no está entre comillas, se devuelve null y no se preflight-ea
// (mejor no ejecutar nada que rechazar un comando válido por heurística).
export function extractInlineNodeScript(command) {
  const match = String(command ?? '').match(INLINE_NODE_RE)
  if (!match) return null
  const raw = match[1].trim()
  const quote = raw[0]
  if ((quote !== '"' && quote !== "'") || !raw.endsWith(quote)) return null
  return raw.slice(1, -1).replace(/\\(["'])/g, '$1')
}

function parseJs(script) {
  // Un check inline puede ser script (require/return) o módulo (import). El
  // mismo parser debe aceptar ambos; antes el preflight rechazaba ESM que la
  // suite sí aceptaba.
  let lastError = null
  for (const options of [
    { sourceType: 'script', allowReturnOutsideFunction: true },
    { sourceType: 'module' },
  ]) {
    try {
      return { ast: parse(script, options) }
    } catch (err) {
      lastError = err
    }
  }
  return {
    error: `sintaxis JS inválida: ${firstLine(lastError?.message ?? lastError)}`,
    line: lastError?.loc?.line ?? null,
    column: lastError?.loc?.column ?? null,
  }
}

function gateIssues(ast) {
  const issues = []
  walk(ast, node => {
    if (node.type !== 'CallExpression') return
    if (node.callee?.type !== 'Identifier' || node.callee.name !== 'gate') return
    const args = node.arguments ?? []
    const line = node.loc?.start?.line ?? null
    const column = node.loc?.start?.column ?? null
    if (args.length > MAX_GATE_ARGS) {
      issues.push({ error: `gate() con ${args.length} argumentos (máximo ${MAX_GATE_ARGS})`, line, column })
    }
    if (args.some(arg => arg.type === 'Identifier' && arg.name === 'undefined')) {
      issues.push({ error: 'gate() recibe "undefined"', line, column })
    }
  })
  const seen = new Set()
  return issues.filter(issue => {
    const key = `${issue.error}|${issue.line}|${issue.column}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function gateErrors(ast) {
  return gateIssues(ast).map(issue => issue.error)
}

// Validador SQL conservador: detecta el caso real (`undefined` como columna),
// comillas sin cerrar y paréntesis desbalanceados. No sustituye a un parser SQL.
export function validateSql(sql) {
  const text = String(sql ?? '').trim()
  if (!text) return ['SQL vacío']
  const errors = []
  const withoutStrings = text
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""')
  if (/\bundefined\b/i.test(withoutStrings)) errors.push('SQL contiene "undefined"')
  if ((text.match(/'/g) ?? []).length % 2 !== 0) errors.push('SQL con comillas simples sin cerrar')
  if ((text.match(/"/g) ?? []).length % 2 !== 0) errors.push('SQL con comillas dobles sin cerrar')

  let depth = 0
  let single = false
  let double = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === "'" && !double) single = !single
    else if (ch === '"' && !single) double = !double
    else if (!single && !double) {
      if (ch === '(') depth++
      else if (ch === ')') depth--
      if (depth < 0) break
    }
  }
  if (depth !== 0) errors.push('SQL con paréntesis desbalanceados')
  return [...new Set(errors)]
}

// `cmd.exe` no tiene modo parse-only. Validación conservadora: comillas y
// escape final. No intenta interpretar la gramática completa de cmd.
export function validateCmdText(text) {
  const cmd = String(text ?? '').trim()
  if (!cmd) return ['comando vacío']
  const errors = []
  let inQuote = false
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i]
    if (ch === '^') { i++; continue }
    if (ch === '"') inQuote = !inQuote
  }
  if (inQuote) errors.push('cmd: comillas dobles sin cerrar')
  if (/(^|[^^])\^\s*$/.test(cmd)) errors.push('cmd: escape final ^ sin continuación')
  return errors
}

function stripOuterQuotes(raw) {
  const text = String(raw ?? '').trim()
  const quote = text[0]
  if ((quote === '"' || quote === "'") && text.endsWith(quote)) return text.slice(1, -1)
  return text
}

function validatePowerShellScript(script) {
  const encoded = Buffer.from(PS_PARSE_SCRIPT, 'utf16le').toString('base64')
  for (const bin of ['pwsh', 'powershell']) {
    const res = spawnSync(bin, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      input: script,
      encoding: 'utf8',
      timeout: 2000,
      windowsHide: true,
    })
    if (res.error?.code === 'ENOENT') continue
    // Un arranque lento de PowerShell es instrumento/entorno, no sintaxis.
    if (res.error?.code === 'ETIMEDOUT') continue
    if (res.error) {
      return { errors: [`no se pudo validar PowerShell: ${firstLine(res.error.message)}`], skipped: false }
    }
    if (res.status !== 0) {
      return { errors: [`sintaxis de PowerShell inválida: ${firstLine(res.stdout || res.stderr)}`], skipped: false }
    }
    return { errors: [], skipped: false }
  }
  return { errors: [], skipped: true, reason: 'pwsh/powershell no disponible' }
}

function validateNodeFile(file, cwd) {
  try {
    const source = readFileSync(join(cwd, file), 'utf8')
    const parsed = parseJs(source)
    if (parsed.error) {
      return {
        errors: [`${file}: ${parsed.error}`],
        issues: [{ error: parsed.error, file, line: parsed.line, column: parsed.column }],
      }
    }
    const issues = gateIssues(parsed.ast).map(issue => ({ ...issue, file }))
    return { errors: issues.map(issue => issue.error), issues }
  } catch (err) {
    if (err.code === 'ENOENT') {
      const error = `archivo no encontrado: ${file}`
      return { errors: [error], issues: [{ error, file }] }
    }
    const error = `no se pudo leer ${file}: ${firstLine(err.message)}`
    return { errors: [error], issues: [{ error, file }] }
  }
}

function validateShellScript(script) {
  const shell = process.platform === 'win32' ? 'bash' : '/bin/sh'
  const res = spawnSync(shell, ['-n'], {
    input: script,
    encoding: 'utf8',
    timeout: 2000,
    windowsHide: true,
  })
  if (res.error?.code === 'ENOENT' || res.error?.code === 'ETIMEDOUT') {
    return { errors: [], skipped: true, reason: `${shell} no disponible (${res.error.code})` }
  }
  if (res.error) {
    return { errors: [`no se pudo validar shell: ${firstLine(res.error.message)}`], skipped: false }
  }
  // WSL en Windows puede devolver UTF-16LE con NULs intercalados: normalizar
  // antes de clasificar el error como parser no utilizable.
  const stderr = String(res.stderr || res.stdout || '').replace(/\u0000/g, '')
  // En Windows, `bash` puede existir como relay de WSL sin distro instalada:
  // no es un error de sintaxis del check, es un parser no utilizable.
  if (/WSL|execvpe|No such file or directory|not recognized|E_UNEXPECTED|Catastrophic failure|Bash\/Service/i.test(stderr)) {
    return { errors: [], skipped: true, reason: `bash no utilizable: ${firstLine(stderr)}` }
  }
  if (res.status !== 0) {
    return { errors: [`sintaxis de shell inválida: ${firstLine(stderr)}`], skipped: false }
  }
  return { errors: [], skipped: false }
}

// Puro y testeable: devuelve los problemas de forma y si se pudo validar.
// `issues` es la versión estructurada (check/comando/archivo/línea/error) para
// que el humano localice el check ofensor sin buscar offsets.
export function preflightCheckResult(command, { cwd = process.cwd() } = {}) {
  const cmd = String(command ?? '').trim()
  const commandIssues = (errors) => (errors ?? []).map(error => ({ error, command: cmd }))
  if (!cmd) return { errors: ['comando vacío'], issues: commandIssues(['comando vacío']), skipped: false }

  // node -e / node --eval
  const inline = extractInlineNodeScript(cmd)
  if (inline !== null) {
    const parsed = parseJs(inline)
    const issues = parsed.error
      ? [{ error: parsed.error, line: parsed.line, column: parsed.column, command: cmd }]
      : gateIssues(parsed.ast).map(issue => ({ ...issue, command: cmd }))
    return { errors: issues.map(issue => issue.error), issues, skipped: false }
  }

  // node <archivo>
  const nodeFile = cmd.match(NODE_FILE_RE)
  if (nodeFile) {
    const file = nodeFile[1] || nodeFile[2] || nodeFile[3]
    const checked = validateNodeFile(file, cwd)
    return {
      errors: checked.errors,
      issues: checked.issues.map(issue => ({ ...issue, command: cmd })),
      skipped: false,
    }
  }

  // psql/mysql/sqlite -c|-e "SQL"
  if (SQL_COMMAND_RE.test(cmd)) {
    const sql = cmd.match(SQL_SCRIPT_RE)
    const errors = sql ? validateSql(sql[2]) : []
    return { errors, issues: commandIssues(errors), skipped: false }
  }

  // bash/sh -c "..."
  const shell = cmd.match(SHELL_SCRIPT_RE)
  if (shell) {
    const checked = validateShellScript(stripOuterQuotes(shell[2]))
    return { ...checked, issues: commandIssues(checked.errors) }
  }

  // pwsh/powershell -Command "..."
  const powershell = cmd.match(POWERSHELL_SCRIPT_RE)
  if (powershell) {
    const checked = validatePowerShellScript(stripOuterQuotes(powershell[1]))
    return { ...checked, issues: commandIssues(checked.errors) }
  }

  // cmd /c "..."
  const cmdWrapped = cmd.match(CMD_SCRIPT_RE)
  if (cmdWrapped) {
    const errors = validateCmdText(stripOuterQuotes(cmdWrapped[1]))
    return { errors, issues: commandIssues(errors), skipped: false }
  }

  // En Windows, `shell: true` ejecuta con cmd.exe. Validación conservadora
  // para comandos sueltos (sin wrapper explícito).
  if (process.platform === 'win32') {
    const errors = validateCmdText(cmd)
    return { errors, issues: commandIssues(errors), skipped: false }
  }

  return { errors: [], issues: [], skipped: false }
}

export function preflightCheckCommand(command, options = {}) {
  return preflightCheckResult(command, options).errors
}
