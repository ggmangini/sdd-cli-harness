import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'fs'
import { spawnSync } from 'child_process'
import { tmpdir } from 'os'
import { join } from 'path'
import { pathToFileURL } from 'url'
import {
  ensureWatchdogArtifacts,
  checkWatchdogArtifacts,
  getOpenCodeWatchdogPlugin,
  getWatchdogPolicySource,
  WATCHDOG_POLICY,
  OPENCODE_PLUGIN,
  CLAUDE_HOOK,
  CLAUDE_QUESTION_HOOK,
} from '../../src/scaffold/watchdogArtifacts.js'

describe('watchdog artifacts', () => {
  test('genera plugin OpenCode y hook Claude sin pisar settings ajenos', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'watchdog-'))
    try {
      mkdirSync(join(dir, '.claude'), { recursive: true })
      writeFileSync(join(dir, '.claude', 'settings.json'), JSON.stringify({
        permissions: { deny: ['Bash(rm -rf /)'] },
        hooks: { PreToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'echo edit' }] }] },
      }, null, 2))

      const res = await ensureWatchdogArtifacts(dir)
      expect(res.settingsUpdated).toBe(true)

      const plugin = readFileSync(join(dir, OPENCODE_PLUGIN), 'utf8')
      expect(plugin).toContain('Plugin.define')
      expect(plugin).toContain('ctx.shell.hook("create.before"')
      expect(plugin).toContain('event.timeout')
      expect(plugin).toContain('HARNESS_WATCHDOG_MODE')
      expect(plugin).toContain('ctx.event.subscribe')
      expect(plugin).toContain('createWatchdogPolicy')
      expect(plugin).toContain('ctx.session.interrupt')
      expect(plugin).toContain('normalizeLifecycle')
      expect(plugin).toContain('external-hook')
      expect(plugin).toContain('external_untracked')
      expect(plugin).toContain('session_id')
      expect(plugin).toContain('role')
      expect(getOpenCodeWatchdogPlugin()).toBe(plugin)

      const policy = readFileSync(join(dir, WATCHDOG_POLICY), 'utf8')
      expect(policy).toContain('createWatchdogPolicy')
      expect(getWatchdogPolicySource()).toBe(policy)

      const hook = readFileSync(join(dir, CLAUDE_HOOK), 'utf8')
      expect(hook).toContain('claude-hook')
      expect(hook).toContain('AGENT_EVENTS')
      expect(hook).toContain('external-hook')
      expect(hook).toContain('external_untracked')

      const settings = JSON.parse(readFileSync(join(dir, '.claude', 'settings.json'), 'utf8'))
      expect(settings.permissions.deny).toEqual(['Bash(rm -rf /)'])
      expect(settings.hooks.PreToolUse.some(e => e.matcher === 'Edit')).toBe(true)
      expect(settings.hooks.PreToolUse.some(e =>
        e.hooks?.some(h => h.command.includes('harness-tool-event.mjs before'))
      )).toBe(true)
      expect(settings.hooks.PostToolUse.some(e =>
        e.hooks?.some(h => h.command.includes('harness-tool-event.mjs after'))
      )).toBe(true)

      // Idempotente: no duplica hooks.
      await ensureWatchdogArtifacts(dir)
      const again = JSON.parse(readFileSync(join(dir, '.claude', 'settings.json'), 'utf8'))
      expect(again.hooks.PreToolUse.filter(e =>
        e.hooks?.some(h => h.command.includes('harness-tool-event.mjs before'))
      )).toHaveLength(1)

      const check = await checkWatchdogArtifacts(dir)
      expect(check.missing).toEqual([])
      expect(check.different).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('policy: observe no interrumpe, enforce aplica circuit breaker y evita duplicados tardíos', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'watchdog-'))
    try {
      await ensureWatchdogArtifacts(dir)
      const mod = await import(pathToFileURL(join(dir, WATCHDOG_POLICY)).href + `?t=${Date.now()}`)

      const observe = mod.createWatchdogPolicy({ mode: 'observe', queueTimeoutMs: 1000 })
      expect(observe.onQueued({ sessionID: 's', callID: 'c', tool: 'bash' }, 0).action).toBe('tracked')
      expect(observe.check(1500).action).toBe('observe')
      expect(observe.onStarted({ sessionID: 's', callID: 'c' }, 1600).action).toBe('started')
      expect(observe.onQueued({ sessionID: 's', callID: 'c' }, 1700).action).toBe('ignore')

      const enforce = mod.createWatchdogPolicy({ mode: 'enforce', queueTimeoutMs: 1000, cooldownMs: 60000 })
      enforce.onQueued({ sessionID: 's2', callID: 'c2', tool: 'bash' }, 0)
      expect(enforce.check(1500).action).toBe('interrupt')
      expect(enforce.check(1600).action).toBe('circuit_open')
      expect(enforce.stats().interrupts).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('check detecta artefactos faltantes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'watchdog-'))
    try {
      const check = await checkWatchdogArtifacts(dir)
      expect(check.missing).toEqual(expect.arrayContaining([WATCHDOG_POLICY, OPENCODE_PLUGIN, CLAUDE_HOOK]))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('CLI-8: hook genérico emite agent.* con lifecycle y degrada a tool.* con external_untracked', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'watchdog-'))
    try {
      const written = await ensureWatchdogArtifacts(dir)
      const env = { ...process.env, HARNESS_TICKET: 'P-1' }
      const lifecycle = spawnSync(process.execPath, [written.hookPath, 'agent-end'], {
        cwd: dir,
        env,
        input: JSON.stringify({
          agent_type: 'qa',
          session_id: 'child-1',
          parent_session_id: 'parent-1',
          duration_ms: 1500,
        }),
        encoding: 'utf8',
      })
      expect(lifecycle.status).toBe(0)
      const tool = spawnSync(process.execPath, [written.hookPath, 'before'], {
        cwd: dir,
        env,
        input: JSON.stringify({
          tool_name: 'Task',
          tool_input: { description: 'delegar' },
        }),
        encoding: 'utf8',
      })
      expect(tool.status).toBe(0)

      const lines = readFileSync(join(dir, '.harness', 'telemetry', 'tools.jsonl'), 'utf8')
        .trim().split('\n').map(line => JSON.parse(line))
      expect(lines[0]).toMatchObject({
        ticket: 'P-1',
        role: 'qa',
        session_id: 'child-1',
        parent_session_id: 'parent-1',
        event: 'agent.end',
        outcome: 'ok',
        duration_ms: 1500,
        source: 'external-hook',
      })
      expect(lines[1]).toMatchObject({
        source: 'claude-hook',
        phase: 'before',
        tool_name: 'Task',
        external_untracked: true,
        subagent: true,
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
