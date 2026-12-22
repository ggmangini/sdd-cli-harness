import { runProcess, resolveCommandTimeout } from '../utils/process.js'

// Ejecuta un comando de shell y captura salida (para verificación máquina:
// el exit code decide, no el criterio de nadie).
// Retorna { code, output, pid, spawned_at, finished_at, duration_ms, timedOut }.
// code !== 0 = fallo (incluye binario inexistente). El timeout se infiere del
// tipo de comando (estático 60 s, DB/API 120 s, build/migración/install 180 s)
// salvo que el llamador pase uno explícito.
function resolveShell(shell) {
  if (!shell || shell === 'auto') return true
  if (shell === 'bash') return process.platform === 'win32' ? 'bash.exe' : 'bash'
  if (shell === 'sh') return 'sh'
  if (shell === 'cmd') return 'cmd.exe'
  if (shell === 'powershell') return 'powershell.exe'
  return true
}

export function runShellCommand(cmd, cwd = process.cwd(), timeoutMs = null, env = process.env, shell = 'auto') {
  return runProcess({
    command: cmd,
    cwd,
    shell: resolveShell(shell),
    kind: 'shell',
    timeoutMs: resolveCommandTimeout(cmd, timeoutMs),
    env,
  })
}
