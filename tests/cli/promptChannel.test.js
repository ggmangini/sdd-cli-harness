import {
  askConfirm,
  hasInteractiveTTY,
  promptTimeoutMs,
  promptWithTimeout,
  PromptTimeoutError,
  InteractiveRequiredError,
  DEFAULT_PROMPT_TIMEOUT_MS,
  MIN_PROMPT_TIMEOUT_MS,
  MAX_PROMPT_TIMEOUT_MS,
} from '../../src/cli/prompt.js'

const ENV_KEYS = ['CI', 'HARNESS_NONINTERACTIVE', 'HARNESS_NO_SPAWN', 'HARNESS_AGENT_RUN', 'CLAUDECODE', 'HARNESS_PROMPT_TIMEOUT_MS']

function setTTY(value) {
  Object.defineProperty(process.stdin, 'isTTY', { value, configurable: true })
  Object.defineProperty(process.stdout, 'isTTY', { value, configurable: true })
}

describe('canal de prompts humanos', () => {
  let originalIn
  let originalOut
  let originalEnv

  beforeEach(() => {
    originalIn = process.stdin.isTTY
    originalOut = process.stdout.isTTY
    originalEnv = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]))
    for (const key of ENV_KEYS) delete process.env[key]
  })

  afterEach(() => {
    Object.defineProperty(process.stdin, 'isTTY', { value: originalIn, configurable: true })
    Object.defineProperty(process.stdout, 'isTTY', { value: originalOut, configurable: true })
    for (const key of ENV_KEYS) {
      if (originalEnv[key] === undefined) delete process.env[key]
      else process.env[key] = originalEnv[key]
    }
  })

  test('exige stdin y stdout TTY y no CI/non-interactive', () => {
    setTTY(true)
    expect(hasInteractiveTTY()).toBe(true)
    setTTY(false)
    expect(hasInteractiveTTY()).toBe(false)
    setTTY(true)
    process.env.CI = '1'
    expect(hasInteractiveTTY()).toBe(false)
    delete process.env.CI
    process.env.HARNESS_NONINTERACTIVE = '1'
    expect(hasInteractiveTTY()).toBe(false)
  })

  test('en modo agente no llama a inquirer: emite checkpoint', async () => {
    setTTY(true)
    process.env.HARNESS_NO_SPAWN = '1'
    let called = false
    await expect(askConfirm('mergeConfirm', {
      message: '¿Confirmas?',
      options: {},
      prompt: () => { called = true; return Promise.resolve({ value: true }) },
      timeoutMs: 50,
    })).rejects.toBeInstanceOf(InteractiveRequiredError)
    expect(called).toBe(false)
  })

  test('en terminal real usa el prompt inyectado', async () => {
    setTTY(true)
    await expect(askConfirm('mergeConfirm', {
      message: '¿Confirmas?',
      options: {},
      prompt: async () => ({ value: true }),
      timeoutMs: 100,
    })).resolves.toBe(true)
  })

  test('promptWithTimeout expira y cierra el prompt', async () => {
    let closed = false
    const hanging = () => {
      const p = new Promise(() => {})
      p.ui = { close: () => { closed = true } }
      return p
    }
    await expect(promptWithTimeout([], { timeoutMs: 20, prompt: hanging }))
      .rejects.toBeInstanceOf(PromptTimeoutError)
    expect(closed).toBe(true)
  })

  test('askConfirm traduce el timeout a checkpoint humano', async () => {
    setTTY(true)
    await expect(askConfirm('mergeConfirm', {
      message: '¿Confirmas?',
      options: {},
      prompt: () => new Promise(() => {}),
      timeoutMs: 20,
    })).rejects.toMatchObject({
      name: 'InteractiveRequiredError',
      reason: 'timeout',
    })
  })

  test('el timeout se clampea y 0 no lo desactiva', () => {
    expect(promptTimeoutMs()).toBe(DEFAULT_PROMPT_TIMEOUT_MS)
    process.env.HARNESS_PROMPT_TIMEOUT_MS = '1'
    expect(promptTimeoutMs()).toBe(MIN_PROMPT_TIMEOUT_MS)
    process.env.HARNESS_PROMPT_TIMEOUT_MS = '999999'
    expect(promptTimeoutMs()).toBe(MAX_PROMPT_TIMEOUT_MS)
    process.env.HARNESS_PROMPT_TIMEOUT_MS = '0'
    expect(promptTimeoutMs()).toBe(DEFAULT_PROMPT_TIMEOUT_MS)
    process.env.HARNESS_PROMPT_TIMEOUT_MS = 'no-es-numero'
    expect(promptTimeoutMs()).toBe(DEFAULT_PROMPT_TIMEOUT_MS)
  })
})
