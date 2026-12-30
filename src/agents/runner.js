import chalk from 'chalk'
import { runProcess } from '../utils/process.js'
import fsExtra from 'fs-extra'
const { readFile } = fsExtra
import { join } from 'path'
import { appendAgentEvent, agentOutcomeFromRun, phaseForRole } from '../runtime/agentEvents.js'
import { registerRun, finishRun, acquireWriterLease, releaseWriterLease, newRunId } from '../runtime/supervisor.js'
import { acquireProjectLease, releaseProjectLease } from '../runtime/projectLease.js'

// ─── Backend ejecutor de agentes ─────────────────────────────────────────────
// El CLI escribe handoffs (progress/current.md) y espera archivos del agente.
// Con `agents.runner` configurado (`opencode` | `claude`), además LANZA el
// agente como subproceso no-interactivo con la tarea del handoff y espera su
// resultado con el budget del comando. Sin runner (default '') todo sigue
// igual: se espera al agente externo. Sin comandos, flags ni deps nuevas.
//
// Contrato único para ambos runners: prompt entra, archivos salen, el exit
// code decide. No spawnea si ya hay agente presente: hijo propio
// (HARNESS_AGENT_RUN=1), sesión de Claude (CLAUDECODE=1, marcador oficial)
// u opt-out explícito (HARNESS_NO_SPAWN=1, la vía para opencode-led —
// opencode no publica marcador y no se inventa ninguno). Ante duda se aborta
// el spawn con mensaje accionable y se sigue a la espera externa — nunca se
// adivina.

export const AGENT_RUN_ENV = 'HARNESS_AGENT_RUN'
// Opt-out explícito: con HARNESS_NO_SPAWN=1 el CLI jamás spawnea (modo
// agent-led: la sesión presente hace el leaf work y el CLI solo espera).
export const NO_SPAWN_ENV = 'HARNESS_NO_SPAWN'
export const SUPPORTED_RUNNERS = ['opencode', 'claude']
// Marcadores VERIFICADOS de sesión de agente (docs oficiales). Claude Code
// pone CLAUDECODE=1 en todo subproceso que spawnea (Bash/PowerShell, hooks,
// MCP) justamente para detectar este caso. opencode no publica marcador
// propio: no se inventa ninguno (para opencode-led usa HARNESS_NO_SPAWN=1).
export const AGENT_SESSION_MARKERS = [
  { var: 'CLAUDECODE', values: ['1'], runner: 'claude' },
]

// Puro (env inyectable para tests): ¿corre esto dentro de una sesión de
// agente o de un hijo spawneado por el propio harness?
export function detectAgentSession(env = process.env) {
  if (env[AGENT_RUN_ENV]) return { inSession: true, marker: AGENT_RUN_ENV, nested: true }
  for (const m of AGENT_SESSION_MARKERS) {
    if (m.values.includes((env[m.var] ?? '').toString())) {
      return { inSession: true, marker: m.var, runner: m.runner, nested: false }
    }
  }
  return { inSession: false }
}

// Puro: ¿hay un agente conduciendo (modo agent-led)? Opt-out explícito,
// hijo propio o sesión detectada. Las esperas usan esto para NO cortarse:
// con agente en curso repiten ciclos en vez de soltar el flujo o preguntar
// (en no-TTY el prompt es un corte, no una opción).
export function isAgentLed(env = process.env) {
  if ((env[NO_SPAWN_ENV] ?? '').toString() === '1') return true
  return detectAgentSession(env).inSession
}

// Puro: qué modo aplica según config. `invalid` no revienta el comando — el
// llamador avisa y sigue a espera externa (fallar el gate por un typo en
// config sería peor castigo que el error).
export function resolveAgentRunner(harness) {
  const raw = (harness?.agents?.runner ?? '').toString().trim().toLowerCase()
  if (!raw) return { mode: 'external' }
  if (SUPPORTED_RUNNERS.includes(raw)) return { mode: 'spawn', runner: raw }
  return { mode: 'invalid', runner: raw }
}

// Puros: argv exactos por runner (verificados contra --help real de cada CLI).
// opencode `run` ya es no-interactivo por defecto; claude `-p` es print mode.
export function buildOpencodeArgs(prompt) {
  return ['run', prompt]
}

export function buildClaudeArgs(prompt) {
  return ['-p', prompt, '--output-format', 'text']
}

export function buildAgentArgs(runner, prompt) {
  if (runner === 'opencode') return buildOpencodeArgs(prompt)
  if (runner === 'claude') return buildClaudeArgs(prompt)
  throw new Error(`Runner desconocido: "${runner}" (usa: ${SUPPORTED_RUNNERS.join(', ')})`)
}

// Spawn sin shell (argv exacto, cero quoting): determinístico cross-platform.
// Retorna { code, output }. code 124 = timeout (proceso matado), 127 =
// binario inexistente o error de spawn. No usa runShellCommand a propósito:
// ese helper pasa por shell y un prompt largo con comillas es frágil ahí.
export function spawnAgentCommand(runner, prompt, cwd = process.cwd(), timeoutMs = 30 * 60 * 1000, options = {}) {
  const idleTimeoutMs = Number(options.idleTimeoutMs)
  return runProcess({
    command: runner,
    args: buildAgentArgs(runner, prompt),
    cwd,
    timeoutMs,
    idleTimeoutMs: Number.isFinite(idleTimeoutMs) && idleTimeoutMs > 0 ? idleTimeoutMs : 10 * 60 * 1000,
    queueTimeoutMs: options.queueTimeoutMs,
    kind: 'agent',
    shell: false,
    env: { ...process.env, ...(options.env ?? {}), [AGENT_RUN_ENV]: '1' },
  })
}

// Punto único de cableado: tras cada writeCurrent con espera de archivos.
// Lee el handoff recién escrito como prompt y lanza el runner configurado.
// Retorna { spawned }. Con { allowSpawn: false } (modo --no-wait: solo
// preparar y salir) o anidado o sin runner, no hace nada. Con `expectFiles`,
// si nada falta (re-run) ni siquiera spawnea.
export async function maybeSpawnAgent({ cwd = process.cwd(), timeoutMs = 30 * 60 * 1000, idleTimeoutMs = null, allowSpawn = true, expectFiles = null, ticketId = null, role = null, phase = null } = {}) {
  if (!allowSpawn) return { spawned: false, reason: 'no-wait' }
  if ((process.env[NO_SPAWN_ENV] ?? '').toString() === '1') {
    return { spawned: false, reason: 'disabled' }
  }
  const session = detectAgentSession()
  if (session.inSession) {
    if (session.nested) return { spawned: false, reason: 'nested' }
    console.log(chalk.gray(`  ○ Sesión de agente detectada (${session.marker}) — el agente presente trabaja, solo espero sus archivos`))
    return { spawned: false, reason: 'in-agent-session' }
  }
  if (expectFiles) {
    const { missingFiles } = await import('../gates/agentWait.js')
    if ((await missingFiles(expectFiles, cwd)).length === 0) return { spawned: false, reason: 'already-done' }
  }
  let harness = null
  try {
    const { loadConfig } = await import('../config/loader.js')
    harness = (await loadConfig(cwd))?.harness ?? null
  } catch {
    return { spawned: false, reason: 'no-config' }
  }
  const sel = resolveAgentRunner(harness)
  if (sel.mode === 'external') return { spawned: false, reason: 'unconfigured' }
  if (sel.mode === 'invalid') {
    console.log(chalk.yellow(`  ⚠ agents.runner="${sel.runner}" inválido (usa: ${SUPPORTED_RUNNERS.join(', ')}) — esperando al agente externo`))
    return { spawned: false, reason: 'invalid' }
  }
  let prompt = ''
  try {
    prompt = await readFile(join(cwd, 'progress', 'current.md'), 'utf8')
  } catch {
    console.log(chalk.yellow(`  ⚠ Sin progress/current.md — nada que encargar al agente (${sel.runner})`))
    return { spawned: false, reason: 'no-handoff' }
  }
  if (!prompt.trim()) return { spawned: false, reason: 'empty-handoff' }
  console.log(chalk.cyan(`  ▶ Agente (${sel.runner}): ejecutando tarea de progress/current.md...`))
  const watchdog = harness?.runtime?.watchdog ?? {}
  // El agente escribe archivos del ticket: debe entrar por el mismo lease que
  // el CLI que lo lanzó. Si el padre no tiene lease, se adquiere uno propio.
  const inheritedOwner = process.env.HARNESS_WRITER_OWNER
  const owner = inheritedOwner || `agent:${process.pid}`
  const runId = newRunId(sel.runner)
  const sessionId = runId
  const parentSessionId = process.env.HARNESS_SESSION_ID ?? null
  const eventRole = role ?? sel.runner
  const eventPhase = phase ?? phaseForRole(role) ?? 'agent'
  const ttlMs = Math.max(60 * 60 * 1000, Number(timeoutMs) + 5 * 60 * 1000)
  let lease = null
  let projectLease = null
  if (ticketId) {
    if (!inheritedOwner) {
      try {
        projectLease = await acquireProjectLease({ owner, runId, pid: process.pid, ttlMs }, cwd)
      } catch (err) {
        console.log(chalk.yellow(`  ⚠ No se pudo adquirir el lease de proyecto: ${err.message}`))
        return { spawned: false, reason: 'lease-error' }
      }
      if (!projectLease.acquired) {
        console.log(chalk.yellow(
          `  ⚠ Proyecto con otro writer activo (${projectLease.lease?.owner ?? 'desconocido'}); no se lanza el agente.`
        ))
        return { spawned: false, reason: 'lease-busy' }
      }
    }
    try {
      lease = await acquireWriterLease(ticketId, {
        owner,
        runId,
        pid: process.pid,
        ttlMs,
      }, cwd)
    } catch (err) {
      if (projectLease?.acquired) await releaseProjectLease({ owner }, cwd).catch(() => {})
      console.log(chalk.yellow(`  ⚠ No se pudo adquirir el lease para el agente: ${err.message}`))
      return { spawned: false, reason: 'lease-error' }
    }
    if (!lease.acquired) {
      if (projectLease?.acquired) await releaseProjectLease({ owner }, cwd).catch(() => {})
      console.log(chalk.yellow(
        `  ⚠ Ticket ${ticketId} tiene otro writer activo (${lease.lease?.owner ?? 'desconocido'}); no se lanza el agente.`
      ))
      return { spawned: false, reason: 'lease-busy' }
    }
  }
  const tracked = ticketId
    ? await registerRun(ticketId, {
        runId,
        role: eventRole,
        command: `agent:${sel.runner}`,
        owner,
        pid: process.pid,
        session_id: sessionId,
        parent_session_id: parentSessionId,
      }, cwd).catch(() => null)
    : null
  await appendAgentEvent(cwd, ticketId, {
    role: eventRole,
    phase: eventPhase,
    session_id: sessionId,
    parent_session_id: parentSessionId,
    event: 'agent.start',
    outcome: 'running',
    source: 'cli-worker',
  })
  let res
  try {
    res = await spawnAgentCommand(sel.runner, prompt, cwd, timeoutMs, {
      idleTimeoutMs: idleTimeoutMs ?? watchdog.idle_timeout_ms,
      queueTimeoutMs: watchdog.queue_timeout_ms,
      env: ticketId ? { HARNESS_WRITER_OWNER: owner, HARNESS_RUN_ID: runId } : {},
    })
  } catch (err) {
    res = { code: 1, output: err?.message ?? String(err), duration_ms: null }
  }
  const { outcome, reason } = agentOutcomeFromRun(res)
  const runStatus = outcome === 'ok'
    ? 'completed'
    : outcome === 'timeout'
      ? 'timeout'
      : outcome === 'blocked'
        ? 'blocked'
        : 'failed'
  if (tracked?.run?.run_id) {
    await finishRun(ticketId, tracked.run.run_id, {
      status: runStatus,
      exitCode: res.code,
      durationMs: res.duration_ms,
      evidence: [String(res.output ?? '').slice(-1000)].filter(Boolean),
      outcome,
      reason,
    }, cwd).catch(() => {})
  }
  if (ticketId && !inheritedOwner && lease?.acquired) {
    await releaseWriterLease(ticketId, { owner }, cwd).catch(() => {})
  }
  if (projectLease?.acquired) {
    await releaseProjectLease({ owner }, cwd).catch(() => {})
  }
  await appendAgentEvent(cwd, ticketId, {
    role: eventRole,
    phase: eventPhase,
    session_id: sessionId,
    parent_session_id: parentSessionId,
    event: outcome === 'ok' ? 'agent.end' : 'agent.error',
    outcome,
    reason,
    durationMs: res.duration_ms ?? null,
    source: 'cli-worker',
  }).catch(() => {})
  if (res.code !== 0) {
    console.log(chalk.yellow(`  ⚠ Agente (${sel.runner}) terminó en código ${res.code} — sigo a la espera de sus archivos`))
    const tail = (res.output ?? '').trim().slice(-800)
    if (tail) console.log(chalk.gray(`    ${tail.split('\n').join('\n    ')}`))
    if (res.code === 127) {
      console.log(chalk.yellow(`    ¿Instalado y en el PATH? Con runner caído solo queda el agente externo.`))
    }
    if (res.code === 124) {
      console.log(chalk.yellow(`    Excedió el budget — sube --timeout o re-corre el comando.`))
    }
  } else {
    console.log(chalk.green(`  ✓ Agente (${sel.runner}) terminó — verificando sus archivos`))
  }
  return { spawned: true, code: res.code, output: res.output }
}
