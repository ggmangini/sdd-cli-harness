import chalk from 'chalk'
import fsExtra from 'fs-extra'
const { pathExists } = fsExtra
import { join } from 'path'
import { appendAgentEvent, phaseForRole } from '../runtime/agentEvents.js'

export const POLL_MS = 10_000

const sleep = (ms) => new Promise(r => setTimeout(r, ms))

export async function missingFiles(paths, cwd) {
  const out = []
  for (const p of paths) {
    if (!await pathExists(join(cwd, p))) out.push(p)
  }
  return out
}



// Espera a que el agente genere los archivos (el CLI no ejecuta agentes, pero
// sí puede esperarlos dentro del mismo run en vez de soltar el flujo).
// Retorna true si aparecen, false si se agota el timeout (no falla: el que
// llama indica re-ejecutar). Con heartbeat para que no parezca congelado.
export async function waitForAgentFiles(paths, cwd, timeoutMs, agentName, quiet = false) {
  const start = Date.now()
  const mins = Math.max(1, Math.round(timeoutMs / 60000))
  if (!quiet) console.log(chalk.cyan(`\n  ⏳ Esperando al agente ${agentName} (${paths.join(', ')}) — hasta ${mins} min...\n`))
  let lastBeat = 0
  while (Date.now() - start < timeoutMs) {
    if ((await missingFiles(paths, cwd)).length === 0) {
      if (!quiet) console.log(chalk.green(`  ✓ Archivos listos — continuando\n`))
      return true
    }
    await sleep(POLL_MS)
    const elapsed = Date.now() - start
    if (!quiet && elapsed - lastBeat >= 60_000) {
      lastBeat = elapsed
      const missing = await missingFiles(paths, cwd)
      console.log(chalk.gray(`  … ${Math.round(elapsed / 1000)}s esperando ${agentName} (falta: ${missing.join(', ')})`))
    }
  }
  if (!quiet) console.log(chalk.yellow(`\n  ⏱ Sin respuesta del agente ${agentName} tras ${mins} min.`))
  return false
}

// El ticket se deduce del path observado. No se agrega un parámetro a cada
// llamador: las esperas siempre observan progress/<ticket>/...
export function ticketIdFromPaths(paths = []) {
  for (const path of paths) {
    const match = String(path ?? '').match(/^progress\/([^/]+)\//)
    if (match) return match[1]
  }
  return null
}

async function recordAgentSpan(cwd, ticketId, agentName, { event, durationMs = null, outcome, reason = null }) {
  if (!ticketId) return
  await appendAgentEvent(cwd, ticketId, {
    role: agentName,
    phase: phaseForRole(agentName) ?? 'agent',
    event,
    durationMs,
    outcome,
    reason,
    source: 'cli-observer',
  }).catch(() => {})
}

// Decisión automática, sin marcadores ni config:
// - Nada falta → true inmediato (re-run).
// - TTY (humano mirando, proceso persistente) → repite: con agente
//   conduciendo sin preguntar, sin él preguntando.
// - no-TTY con worker spawneado (headless corriendo en background) → UN solo
//   ciclo acotado y false: el proceso CI lo sostiene.
// - no-TTY sin worker (nadie trabaja en background: el runner mata largos)
//   → false inmediato con el siguiente paso. La cadena sigue por re-runs.
//   Jamás cae al prompt (reventaría sin TTY).
export async function waitForAgentFilesLoop(paths, cwd, timeoutMs, agentName, { workerSpawned = false } = {}) {
  const { isAgentLed } = await import('../agents/runner.js')
  if ((await missingFiles(paths, cwd)).length === 0) return true
  const ticketId = ticketIdFromPaths(paths)
  const observe = !workerSpawned && Boolean(ticketId)
  const startedAt = Date.now()
  let outcome = 'timeout'
  let reason = null
  if (observe) await recordAgentSpan(cwd, ticketId, agentName, { event: 'agent.start', outcome: 'running' })
  try {
    if (!process.stdin.isTTY && !workerSpawned) {
      console.log(chalk.yellow(`  ○ Sin worker en background: no retengo el proceso — implementa y re-corre el comando\n`))
      outcome = 'no_worker'
      reason = 'no_worker'
      return false
    }
    if (!process.stdin.isTTY) {
      const ok = await waitForAgentFiles(paths, cwd, timeoutMs, agentName)
      outcome = ok ? 'ok' : 'timeout'
      if (!ok) {
        reason = 'timeout'
        console.log(chalk.yellow(`  ○ Headless sin respuesta tras el budget — re-corre el comando\n`))
      }
      return ok
    }
    for (;;) {
      if (await waitForAgentFiles(paths, cwd, timeoutMs, agentName)) {
        outcome = 'ok'
        return true
      }
      if (isAgentLed()) {
        console.log(chalk.yellow(`  ↻ Agente en curso (modo agent-led) — sigo esperando al agente ${agentName}...\n`))
        continue
      }
      const { again } = await (await import('inquirer')).default.prompt([{
        type: 'confirm', name: 'again',
        message: `¿Seguir esperando al agente ${agentName}?`,
        default: true,
      }])
      if (!again) {
        outcome = 'cancelled'
        reason = 'cancelled'
        return false
      }
    }
  } finally {
    if (observe) {
      await recordAgentSpan(cwd, ticketId, agentName, {
        event: 'agent.end',
        durationMs: Date.now() - startedAt,
        outcome,
        reason,
      })
    }
  }
}

export function timeoutMin(options, def = 30) {
  const n = parseInt(options?.timeout)
  return Number.isFinite(n) && n > 0 ? n : def
}

// Puro: explica por qué el retry loop no tiene a quién esperar. No cambia la
// decisión (sale en el intento 1); solo evita el mensaje opaco.
export function explainWaitForAgent({
  interactive = false,
  workerSpawned = false,
  isTTY = null,
  nonInteractive = null,
} = {}) {
  const tty = isTTY === null ? Boolean(interactive) : Boolean(isTTY)
  const nonInteractiveEnv = nonInteractive === null
    ? process.env.HARNESS_NONINTERACTIVE === '1'
    : Boolean(nonInteractive)

  if (!tty) {
    return {
      reason: 'no_tty',
      message: 'No hay TTY interactiva ni worker que corrija en paralelo.',
      actions: [
        'Usa el checkpoint/question del leader o configura un runner/worker; no necesitas abrir otra consola.',
        'Mientras tanto: corrige lo indicado en progress/current.md y re-corre el comando.',
      ],
    }
  }
  if (nonInteractiveEnv) {
    return {
      reason: 'non_interactive',
      message: 'HARNESS_NONINTERACTIVE=1 desactiva la espera interactiva.',
      actions: [
        'Quita HARNESS_NONINTERACTIVE=1 para permitir el loop interactivo, o usa un worker.',
        'Corrige lo indicado en progress/current.md y re-corre el comando.',
      ],
    }
  }
  return {
    reason: 'no_worker',
    message: 'El CLI no lanzó un worker para corregir los tests en paralelo.',
    actions: [
      'Configura agents.runner (opencode/claude) o ejecuta el fix en la sesión actual.',
      'El stack trace está en progress/current.md; re-corre el comando al terminar.',
    ],
  }
}
