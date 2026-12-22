import { runProcess, hasLiveChildren, liveChildren } from '../../src/utils/process.js'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

describe('registro de hijos y reaping', () => {
  test('runProcess registra el hijo mientras corre y lo quita al terminar', async () => {
    const pending = runProcess({
      command: process.execPath,
      args: ['-e', 'setTimeout(() => process.exit(0), 250)'],
      timeoutMs: 5000,
      kind: 'shell',
    })
    await sleep(60)
    expect(hasLiveChildren()).toBe(true)
    expect(liveChildren().length).toBeGreaterThan(0)
    const result = await pending
    expect(result.code).toBe(0)
    expect(hasLiveChildren()).toBe(false)
  })

  test('timeout mata el árbol y no deja hijos vivos', async () => {
    const result = await runProcess({
      command: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'],
      timeoutMs: 100,
      kind: 'shell',
    })
    expect(result.timedOut).toBe(true)
    expect(result.killedTree).toBe(true)
    expect(hasLiveChildren()).toBe(false)
  })
})
