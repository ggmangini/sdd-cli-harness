import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { jest } from '@jest/globals'
import { runShellCommand } from '../../src/qa/shell.js'
import { runProcess, resolveCommandTimeout, SHELL_TIMEOUTS } from '../../src/utils/process.js'

jest.setTimeout(20000)

describe('runShellCommand — exit, timeout y árbol de procesos', () => {
  test('propaga exit 0 y metadatos de ejecución', async () => {
    const res = await runShellCommand('node -e "process.exit(0)"', process.cwd(), 5000)
    expect(res.code).toBe(0)
    expect(res.pid).toBeTruthy()
    expect(res.spawned_at).toBeTruthy()
    expect(res.finished_at).toBeTruthy()
    expect(res.duration_ms).toBeGreaterThanOrEqual(0)
    expect(res.timedOut).toBe(false)
  })

  test('propaga un exit distinto de 0', async () => {
    const res = await runShellCommand('node -e "process.exit(3)"', process.cwd(), 5000)
    expect(res.code).toBe(3)
  })

  test('timeout devuelve 124 sin esperar al proceso', async () => {
    const started = Date.now()
    const res = await runShellCommand('node -e "setTimeout(()=>{}, 60000)"', process.cwd(), 300)
    expect(res.code).toBe(124)
    expect(res.timedOut).toBe(true)
    expect(Date.now() - started).toBeLessThan(5000)
    expect(res.output).toContain('[TIMEOUT]')
  })

  test('idleTimeout aborta un proceso silencioso aunque el timeout total sea amplio', async () => {
    const started = Date.now()
    const res = await runProcess({
      command: 'node -e "setTimeout(()=>{}, 60000)"',
      cwd: process.cwd(),
      shell: true,
      timeoutMs: 60000,
      idleTimeoutMs: 200,
      kind: 'shell',
    })
    expect(res.code).toBe(125)
    expect(res.stalled).toBe(true)
    expect(res.outcome).toBe('stalled')
    expect(res.output).toContain('[STALLED]')
    expect(Date.now() - started).toBeLessThan(5000)
  })

  test('devuelve command, kind y outcome para diagnóstico', async () => {
    const res = await runShellCommand('node -e "process.exit(0)"', process.cwd(), 5000)
    expect(res.command).toContain('process.exit(0)')
    expect(res.kind).toBe('shell')
    expect(res.outcome).toBe('ok')
  })

  test('H8: propaga env (HARNESS_TICKET) al comando', async () => {
    const res = await runShellCommand(
      `node -e "process.exit(process.env.HARNESS_TICKET === 'P-1' ? 0 : 1)"`,
      process.cwd(),
      5000,
      { ...process.env, HARNESS_TICKET: 'P-1' },
    )
    expect(res.code).toBe(0)
  })

  test('no espera EOF si un hijo conserva stdout/stderr', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shell-child-'))
    const script = join(dir, 'child.js')
    writeFileSync(script, [
      "console.log('padre-listo')",
      "const { spawn } = require('child_process')",
      "const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 5000)'], { stdio: 'inherit' })",
      "child.unref()",
    ].join('\n'))
    try {
      const started = Date.now()
      const res = await runShellCommand(
        `node "${script.replace(/\\/g, '/')}"`,
        process.cwd(),
        10000,
      )
      expect(res.output).toContain('padre-listo')
      expect(Date.now() - started).toBeLessThan(5000)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('resolveCommandTimeout — límites por tipo', () => {
  test('clasifica estático, DB/API, build/install y default', () => {
    expect(resolveCommandTimeout('git status')).toBe(SHELL_TIMEOUTS.static)
    expect(resolveCommandTimeout('psql -c "select 1"')).toBe(SHELL_TIMEOUTS.dbApi)
    expect(resolveCommandTimeout('npm run build')).toBe(SHELL_TIMEOUTS.heavy)
    expect(resolveCommandTimeout('npm test')).toBe(SHELL_TIMEOUTS.default)
  })

  test('un timeout explícito manda sobre la clasificación', () => {
    expect(resolveCommandTimeout('npm run build', 1234)).toBe(1234)
  })
})
