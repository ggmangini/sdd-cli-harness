import { readFile } from 'fs/promises'
import { join } from 'path'

// Precedencia única para todos los comandos de verificación:
//   flag --test-command > harness.qa.test_command > package.json harness:test > scripts.test
// Los scripts de package.json se ejecutan con `npm run <script>`: npm prepara
// el PATH con node_modules/.bin. Devolver el cuerpo suelto rompía binarios
// locales (`playwright`, `jest`, ...) fuera del entorno de npm.
const TICKET_PLACEHOLDER_RE = /\$\{TICKET\}|\{\{ticket\}\}/g

// Acceso único a la config del runner con precedencia v2 (`qa.runner.*`) y
// fallback legacy (`qa.test_*`). Evita que cada consumidor lea una forma u otra.
export function qaRunner(config = {}) {
  const qa = config?.qa ?? {}
  const runner = qa?.runner ?? {}
  return {
    command:       runner.command       ?? qa.test_command       ?? null,
    timeout_ms:    runner.timeout_ms    ?? qa.test_timeout_ms    ?? null,
    result_file:   runner.result_file   ?? qa.test_result_file   ?? null,
    result_format: runner.result_format ?? qa.test_result_format ?? null,
    select:        runner.select        ?? null,
  }
}

// Interpolación declarativa y segura: el ticket viene de Jira, no del shell.
// Solo se aceptan claves con caracteres de ticket; nada de metacaracteres.
export function interpolateTicket(command, ticketId) {
  const text = String(command ?? '')
  const id = String(ticketId ?? '').trim()
  if (!id) return text
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) {
    throw new Error(`ticketId inválido para interpolar test_command: "${id}"`)
  }
  return text.replace(TICKET_PLACEHOLDER_RE, id)
}

export function resolveTestCommand({ flag, config, pkg, ticketId = null } = {}) {
  const explicit = String(flag ?? '').trim()
  if (explicit) return interpolateTicket(explicit, ticketId)

  const configured = String(config ?? '').trim()
  if (configured) return interpolateTicket(configured, ticketId)

  const scripts = pkg?.scripts ?? {}
  if (String(scripts['harness:test'] ?? '').trim()) return 'npm run harness:test'
  if (String(scripts.test ?? '').trim()) return 'npm run test'
  return ''
}

export async function loadProjectTestCommand({ flag, config, cwd, ticketId = null }) {
  let pkg = null
  try {
    pkg = JSON.parse(await readFile(join(cwd, 'package.json'), 'utf8'))
  } catch { /* sin package.json o ilegible: quedan config/flag */ }
  return resolveTestCommand({ flag, config, pkg, ticketId })
}

// Detecta si el comando resuelto termina ejecutando Playwright, incluso a
// través de scripts npm encadenados. Se usa para no ejecutar la suite de otro
// ticket ni fallar con "No tests found" cuando esta ticket no tiene suite.
export function commandRunsPlaywright(command, pkg = null, seen = new Set()) {
  const cmd = String(command ?? '').trim()
  if (!cmd) return false
  if (/\bplaywright\b/i.test(cmd)) return true

  const match = /^npm\s+(?:run|run-script)\s+([A-Za-z0-9:._-]+)/.exec(cmd) ||
    /^npm\s+test\b/.exec(cmd)
  if (!match) return false
  const script = match[1] ?? 'test'
  if (seen.has(script)) return false
  seen.add(script)
  const body = String(pkg?.scripts?.[script] ?? '')
  if (!body) return false
  if (/\bplaywright\b/i.test(body)) return true
  return [...body.matchAll(/npm\s+(?:run|run-script)\s+([A-Za-z0-9:._-]+)/g)]
    .some(m => commandRunsPlaywright(`npm run ${m[1]}`, pkg, seen))
}

export async function isPlaywrightTestCommand(command, cwd = process.cwd()) {
  let pkg = null
  try {
    pkg = JSON.parse(await readFile(join(cwd, 'package.json'), 'utf8'))
  } catch { /* sin package.json: solo inspección directa */ }
  return commandRunsPlaywright(command, pkg)
}
