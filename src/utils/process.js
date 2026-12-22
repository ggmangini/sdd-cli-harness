import { spawn, execFileSync } from 'child_process'
import { appendFile, mkdir } from 'fs/promises'
import { join } from 'path'
import { classifyFailure } from '../runtime/classify.js'

const IS_WINDOWS = process.platform === 'win32'

// Ventana para que stdout/stderr terminen de vaciarse después del `exit` del
// proceso. Si un hijo conserva los descriptores abiertos, no se espera el EOF:
// se cierra el árbol y se devuelve el resultado igual.
export const EXIT_GRACE_MS = 150

// Límites por tipo de comando. El runner no debe quedarse 10-30 minutos
// esperando un proceso que ya no existe.
export const SHELL_TIMEOUTS = {
  static: 60_000,
  dbApi: 120_000,
  heavy: 180_000,
  default: 180_000,
}

const STATIC_RE = /^\s*(?:cat|ls|dir|type|grep|rg|find|where|git\s+(?:status|diff|log|show|rev-parse)|echo|printf|node\s+(?:-e|--eval)|test|\[)\b/i
const DB_API_RE = /\b(?:psql|pg_isready|postgres|mysql|sqlite3?|curl|wget|https?|playwright|puppeteer|selenium|api)\b/i
const HEAVY_RE = /\b(?:migrat(?:e|ion)|build|install|npm\s+(?:i|ci|install)|yarn|pnpm|docker(?:\s+compose)?\s+(?:build|up|run)|prisma\s+(?:migrate|generate))\b/i

// Puro: timeout efectivo para un comando. Un timeout explícito manda.
export function resolveCommandTimeout(cmd, explicitMs = null) {
  const n = Number(explicitMs)
  if (Number.isFinite(n) && n > 0) return n
  const text = String(cmd ?? '')
  if (HEAVY_RE.test(text)) return SHELL_TIMEOUTS.heavy
  if (DB_API_RE.test(text)) return SHELL_TIMEOUTS.dbApi
  if (STATIC_RE.test(text)) return SHELL_TIMEOUTS.static
  return SHELL_TIMEOUTS.default
}

// Mata el proceso y sus descendientes. En Windows `taskkill /T /F` es la vía
// fiable; en POSIX se usa el grupo de procesos (spawn detached).
export function killProcessTree(proc) {
  if (!proc?.pid) return false
  try {
    if (IS_WINDOWS) {
      const killer = spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      })
      killer.on('error', () => {})
      killer.unref?.()
    } else {
      try {
        process.kill(-proc.pid, 'SIGKILL')
      } catch {
        try { proc.kill('SIGKILL') } catch { /* ya terminó */ }
      }
    }
    return true
  } catch {
    return false
  }
}

// Best-effort: solo se llama al abortar (timeout/stall/queue), nunca en el
// camino feliz. En Windows `wmic` puede no existir; en POSIX `ps` es estándar.
export function captureProcessTree(pid) {
  if (!pid) return []
  try {
    if (IS_WINDOWS) {
      const out = execFileSync('wmic', [
        'process', 'where', `ParentProcessId=${pid}`,
        'get', 'ProcessId,Name,CommandLine', '/format:csv',
      ], { encoding: 'utf8', windowsHide: true, timeout: 2000 })
      return out.split('\n').map(line => line.trim()).filter(line => line && !/^Node,/.test(line))
    }
    const out = execFileSync('ps', ['-eo', 'pid=,ppid=,comm=,args='], {
      encoding: 'utf8', timeout: 2000,
    })
    return out.split('\n').map(line => line.trim()).filter(Boolean)
      .map(line => {
        const [childPid, parentPid, comm, ...rest] = line.split(/\s+/)
        return { pid: childPid, ppid: parentPid, name: comm, command: rest.join(' ') }
      })
      .filter(item => item.ppid === String(pid))
  } catch {
    return []
  }
}

async function recordTelemetry(cwd, entry) {
  // Opt-in: no se escribe nada por defecto ni en tests.
  if ((process.env.HARNESS_TELEMETRY ?? '') !== '1') return
  try {
    const dir = join(cwd, '.harness', 'telemetry')
    await mkdir(dir, { recursive: true })
    await appendFile(join(dir, 'tools.jsonl'), JSON.stringify(entry) + '\n', 'utf8')
  } catch { /* best-effort */ }
}

function destroyStreams(proc) {
  for (const stream of [proc?.stdout, proc?.stderr]) {
    if (!stream) continue
    try { stream.removeAllListeners?.() } catch { /* ya cerrado */ }
    try { stream.destroy?.() } catch { /* ya cerrado */ }
  }
}

// ─── Registro de hijos vivos ─────────────────────────────────────────────────
// El CLI no debe cerrar un turno dejando procesos vivos. Todo spawn pasa por
// `runProcess` (registrado aquí) o registra su hijo explícitamente.
const ACTIVE_CHILDREN = new Map()

export function registerChild(proc, meta = {}) {
  if (!proc || !proc.pid) return null
  ACTIVE_CHILDREN.set(proc, { pid: proc.pid, meta, started_at: Date.now() })
  proc.once?.('exit', () => ACTIVE_CHILDREN.delete(proc))
  return proc.pid
}

export function unregisterChild(proc) {
  if (!proc) return
  ACTIVE_CHILDREN.delete(proc)
}

export function liveChildren() {
  return [...ACTIVE_CHILDREN.values()].map(item => ({
    pid: item.pid,
    meta: item.meta,
    age_ms: Date.now() - item.started_at,
  }))
}

export function hasLiveChildren() {
  return ACTIVE_CHILDREN.size > 0
}

export function reapChildren() {
  let killed = 0
  for (const [proc] of ACTIVE_CHILDREN) {
    try {
      if (killProcessTree(proc)) killed++
    } catch { /* best-effort */ }
  }
  ACTIVE_CHILDREN.clear()
  return killed
}

let childReaperInstalled = false
export function installChildReaper() {
  if (childReaperInstalled) return
  childReaperInstalled = true
  process.on('exit', () => reapChildren())
  process.once('SIGINT', () => reapChildren())
  process.once('SIGTERM', () => reapChildren())
}

// Runner único para comandos de shell y agentes. Resuelve por `exit` (no por
// `close`), destruye stdio para no esperar EOF de hijos huérfanos, mata el
// árbol al vencer el timeout y puede abortar por inactividad (`idleTimeoutMs`)
// o por demora en el arranque (`queueTimeoutMs`).
export function runProcess({
  command,
  args = [],
  cwd = process.cwd(),
  timeoutMs = SHELL_TIMEOUTS.default,
  idleTimeoutMs = 0,
  queueTimeoutMs = 0,
  shell = false,
  env = process.env,
  kind = 'shell',
} = {}) {
  return new Promise((resolve) => {
    const requestedAt = new Date()
    let proc
    try {
      proc = spawn(command, args, {
        cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell,
        env,
        windowsHide: true,
        // En POSIX el grupo permite matar a todos los hijos de una vez.
        detached: !IS_WINDOWS,
      })
    } catch (err) {
      resolve({
        code: 127,
        output: err.message,
        pid: null,
        command: String(command ?? ''),
        kind,
        signal: null,
        queued_at: new Date().toISOString(),
        spawned_at: null,
        first_output_at: null,
        finished_at: new Date().toISOString(),
        duration_ms: 0,
        queue_ms: null,
        exec_ms: null,
        model_ms: null,
        exit_code: 127,
        timedOut: false,
        stalled: false,
        queueTimedOut: false,
        killedTree: false,
        outcome: 'spawn_error',
        failureKind: 'environment_blocked',
        environmentBlocked: true,
        infraError: true,
        children: [],
        processTree: [],
      })
      return
    }

    registerChild(proc, { command: String(command ?? ''), kind })
    let output = ''
    let settled = false
    let exitCode = null
    let exitSignal = null
    let killedTree = false
    let timedOut = false
    let stalled = false
    let queueTimedOut = false
    let spawnedAt = null
    let firstOutputAt = null
    let lastActivityAt = null
    let timer = null
    let idleTimer = null
    let queueTimer = null
    let exitTimer = null

    const finish = (code, outcome, extra = {}) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (idleTimer) clearTimeout(idleTimer)
      if (queueTimer) clearTimeout(queueTimer)
      if (exitTimer) clearTimeout(exitTimer)
      const finishedAt = new Date()
      const aborted = timedOut || stalled || queueTimedOut
      const tree = aborted ? captureProcessTree(proc?.pid) : []
      const fullOutput = output.slice(-4000)
      const failure = classifyFailure({
        code, output: fullOutput, outcome, timedOut, stalled, queueTimedOut,
      })
      const result = {
        code,
        output: fullOutput,
        pid: proc?.pid ?? null,
        command: kind === 'agent' ? `${command} (agent)` : String(command ?? ''),
        kind,
        signal: exitSignal,
        queued_at: requestedAt.toISOString(),
        spawned_at: spawnedAt?.toISOString() ?? null,
        first_output_at: firstOutputAt?.toISOString() ?? null,
        last_activity_at: lastActivityAt?.toISOString() ?? null,
        finished_at: finishedAt.toISOString(),
        duration_ms: finishedAt - requestedAt,
        queue_ms: spawnedAt ? spawnedAt - requestedAt : null,
        exec_ms: spawnedAt ? finishedAt - spawnedAt : null,
        model_ms: null,
        exit_code: exitCode ?? code,
        timedOut,
        stalled,
        queueTimedOut,
        killedTree,
        outcome,
        failureKind: failure.kind,
        environmentBlocked: failure.environmentBlocked,
        infraError: failure.infra,
        children: tree,
        processTree: tree,
        ...extra,
      }
      unregisterChild(proc)
      destroyStreams(proc)
      void recordTelemetry(cwd, { ...result, output: undefined })
      resolve(result)
    }

    const armIdle = () => {
      if (!idleTimeoutMs) return
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = setTimeout(() => {
        stalled = true
        killedTree = killProcessTree(proc) || killedTree
        finish(125, 'stalled', { output: output.slice(-4000) + '\n[STALLED]' })
      }, idleTimeoutMs)
    }

    proc.once?.('spawn', () => {
      spawnedAt = new Date()
      if (queueTimer) {
        clearTimeout(queueTimer)
        queueTimer = null
      }
      armIdle()
    })

    if (queueTimeoutMs > 0) {
      queueTimer = setTimeout(() => {
        queueTimedOut = true
        killedTree = killProcessTree(proc) || killedTree
        finish(125, 'queue_timeout', { output: output.slice(-4000) + '\n[QUEUE TIMEOUT]' })
      }, queueTimeoutMs)
    }

    timer = setTimeout(() => {
      timedOut = true
      killedTree = killProcessTree(proc) || killedTree
      finish(124, 'timeout', { output: output.slice(-4000) + '\n[TIMEOUT]' })
    }, timeoutMs)

    const onData = d => {
      output += d
      if (!firstOutputAt) firstOutputAt = new Date()
      lastActivityAt = new Date()
      armIdle()
    }
    proc.stdout?.on('data', onData)
    proc.stderr?.on('data', onData)
    proc.on('error', err => finish(127, 'spawn_error', { output: err.message }))
    proc.on('exit', (code, signal) => {
      if (settled) return
      exitCode = code
      exitSignal = signal
      // El padre terminó. Si un hijo mantiene stdout/stderr, no esperar EOF:
      // dar una ventana breve al flush y después matar el árbol.
      exitTimer = setTimeout(() => {
        if (settled) return
        killedTree = killProcessTree(proc) || killedTree
        finish(exitCode ?? 1, 'orphan_stdio', { output })
      }, EXIT_GRACE_MS)
    })
    proc.on('close', (code, signal) => {
      if (settled) return
      exitSignal = signal ?? exitSignal
      const finalCode = code ?? exitCode ?? 1
      finish(finalCode, finalCode === 0 ? 'ok' : 'exit_nonzero', { output })
    })
  })
}
