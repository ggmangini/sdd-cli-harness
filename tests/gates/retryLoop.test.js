import os from 'os'
import { join } from 'path'
import { mkdtemp, mkdir, rm } from 'fs/promises'
import { retryLoop, RETRY_RESULT } from '../../src/gates/retryLoop.js'
import { explainWaitForAgent } from '../../src/gates/agentWait.js'
import { readDefects } from '../../src/state/defects.js'
import { ResourceLockedError } from '../../src/qa/resourceLock.js'

describe('retryLoop — sin TTY/worker', () => {
  let cwd
  beforeEach(async () => {
    cwd = await mkdtemp(join(os.tmpdir(), 'harness-retry-'))
    await mkdir(join(cwd, 'progress'), { recursive: true })
  })
  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true })
  })

  test('no espera 30 min: un intento y sale a esperar agente', async () => {
    const res = await retryLoop(
      async () => ({ exitCode: 1, failed: 1, errors: ['boom'], failedTests: [] }),
      'PROJ-1',
      cwd,
      { interactive: false, workerSpawned: false }
    )
    expect(res.result).toBe(RETRY_RESULT.WAITING_FOR_AGENT)
    expect(res.attempts).toBe(1)
  })

  test('explica la causa del WAITING_FOR_AGENT', () => {
    const noTty = explainWaitForAgent({
      interactive: false, workerSpawned: false, isTTY: false, nonInteractive: false,
    })
    expect(noTty.reason).toBe('no_tty')
    expect(noTty.message).toContain('TTY')
    expect(noTty.actions.join(' ')).not.toMatch(/Abre una terminal/i)
    expect(noTty.actions.join(' ')).toMatch(/question|runner/i)

    const nonInteractive = explainWaitForAgent({
      interactive: false, workerSpawned: false, isTTY: true, nonInteractive: true,
    })
    expect(nonInteractive.reason).toBe('non_interactive')
    expect(nonInteractive.actions.join(' ')).toContain('HARNESS_NONINTERACTIVE')

    const noWorker = explainWaitForAgent({
      interactive: true, workerSpawned: false, isTTY: true, nonInteractive: false,
    })
    expect(noWorker.reason).toBe('no_worker')
    expect(noWorker.actions.join(' ')).toContain('agents.runner')
  })

  test('not_run no se confunde con verde ni lanza agente', async () => {
    const res = await retryLoop(
      async () => ({
        exitCode: 0,
        failed: 0,
        errors: [],
        failedTests: [],
        notRun: [{ name: 'AT-GATE-INSTALL', reason: 'ya instalado', command: 'npx app:install' }],
      }),
      'PROJ-1',
      cwd,
      { interactive: false, workerSpawned: false }
    )
    expect(res.result).toBe(RETRY_RESULT.NOT_RUN)
    expect(res.lastOutput.notRun).toHaveLength(1)
  })
  test('budget_exceeded se reporta como estado propio y no lanza agente', async () => {
    const res = await retryLoop(
      async () => ({
        exitCode: 0,
        failed: 0,
        errors: [],
        failedTests: [],
        notRun: [{
          name: 'AT-LIVE',
          reason: 'block_budget_exceeded (live-api, 50 ms)',
          command: 'curl /health',
          kind: 'budget_exceeded',
        }],
      }),
      'PROJ-1',
      cwd,
      { interactive: false, workerSpawned: false, gate: 'tests' }
    )
    expect(res.result).toBe(RETRY_RESULT.BUDGET_EXCEEDED)
    const defects = await readDefects('PROJ-1', cwd)
    expect(defects.some(d => d.kind === 'budget_exceeded' && d.owner === 'human')).toBe(true)
    expect(defects.some(d => d.kind === 'product_failed')).toBe(false)
  })

  test('auth_failed no lanza agente y reporta token/credenciales', async () => {
    const res = await retryLoop(
      async () => ({
        exitCode: 1,
        failed: 1,
        errors: ['401 Unauthorized: token has expired'],
        failedTests: [],
        failureKind: 'auth_failed',
        environmentBlocked: true,
      }),
      'PROJ-1',
      cwd,
      { interactive: false, workerSpawned: false, gate: 'tests' }
    )
    expect(res.result).toBe(RETRY_RESULT.INFRA_BLOCKED)
    const defects = await readDefects('PROJ-1', cwd)
    expect(defects.some(d => d.kind === 'environment_blocked' && /autenticación|credenciales/i.test(d.description))).toBe(true)
    expect(defects.some(d => d.kind === 'product_failed')).toBe(false)
  })

  test('un lock se clasifica environment_blocked, no product_failed', async () => {
    const res = await retryLoop(
      async () => { throw new ResourceLockedError('Lock ocupado', { lockPath: 'x.lock', pid: 1, ageMs: 1 }) },
      'PROJ-1',
      cwd,
      { interactive: false, workerSpawned: false, gate: 'tests' }
    )
    expect(res.result).toBe(RETRY_RESULT.INFRA_BLOCKED)
    const defects = await readDefects('PROJ-1', cwd)
    expect(defects.some(d => d.kind === 'environment_blocked' && d.gate === 'tests')).toBe(true)
    expect(defects.some(d => d.kind === 'product_failed')).toBe(false)
  })
})
