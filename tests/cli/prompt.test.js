import {
  MissingDecisionError,
  InteractiveRequiredError,
  askChoice,
  askConfirm,
  askInput,
  hasDecision,
  isNoWait,
  isNonInteractive,
  parseBoolean,
  printCheckpoint,
  printPendingCheckpoint,
  readDecision,
} from '../../src/cli/prompt.js'

describe('decisiones no interactivas', () => {
  beforeEach(() => {
    delete process.env.HARNESS_TEST_DECISION
    delete process.env.HARNESS_TEST_CONFIRM
    delete process.env.HARNESS_NONINTERACTIVE
  })

  test('readDecision prioriza options sobre env', () => {
    process.env.HARNESS_TEST_DECISION = 'env'
    expect(readDecision('testDecision', { testDecision: 'opt' })).toEqual({
      found: true, value: 'opt', source: 'option',
    })
  })

  test('readDecision lee env cuando no hay option', () => {
    process.env.HARNESS_TEST_DECISION = 'env'
    expect(readDecision('testDecision', {})).toEqual({
      found: true, value: 'env', source: 'env',
    })
  })

  test('readDecision no inventa valores', () => {
    expect(readDecision('testDecision', {})).toEqual({ found: false })
  })

  test('isNonInteractive no se activa con --yes ni --no-wait', () => {
    const orig = process.stdin.isTTY
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true })
    try {
      expect(isNonInteractive({ yes: true })).toBe(false)
      expect(isNonInteractive({ wait: false })).toBe(false)
      expect(isNonInteractive({ nonInteractive: true })).toBe(true)
      expect(isNoWait({ wait: false })).toBe(true)
    } finally {
      Object.defineProperty(process.stdin, 'isTTY', { value: orig, configurable: true })
    }
  })

  test('la ausencia de TTY no convierte el flujo en no interactivo por sí sola', () => {
    const orig = process.stdin.isTTY
    Object.defineProperty(process.stdin, 'isTTY', { value: undefined, configurable: true })
    try {
      expect(isNonInteractive({})).toBe(false)
      expect(isNonInteractive({ yes: true, wait: false })).toBe(false)
      expect(isNonInteractive({ nonInteractive: true })).toBe(true)
    } finally {
      Object.defineProperty(process.stdin, 'isTTY', { value: orig, configurable: true })
    }
  })

  test('sin TTY y sin --non-interactive pide terminal en vez de exigir una flag', async () => {
    const orig = process.stdin.isTTY
    Object.defineProperty(process.stdin, 'isTTY', { value: undefined, configurable: true })
    try {
      await expect(askConfirm('mergeConfirm', {
        message: '¿Confirmas el merge?',
        flag: '--confirm-merge',
        options: {},
      })).rejects.toBeInstanceOf(InteractiveRequiredError)
    } finally {
      Object.defineProperty(process.stdin, 'isTTY', { value: orig, configurable: true })
    }
  })

  test('hasDecision exige flag/env, no --yes', () => {
    expect(hasDecision('testDecision', { yes: true })).toBe(false)
    expect(hasDecision('testDecision', { testDecision: false })).toBe(true)
  })

  test('parseBoolean tolera y/n/sí/no y valores inválidos', () => {
    expect(parseBoolean('y')).toBe(true)
    expect(parseBoolean('NO')).toBe(false)
    expect(parseBoolean('sí')).toBe(true)
    expect(parseBoolean('quizá', undefined)).toBeUndefined()
  })

  test('askChoice normaliza mayúsculas y rechaza valores inválidos', async () => {
    await expect(askChoice('arch', {
      choices: [{ value: 'A' }, { value: 'R' }, { value: 'X' }],
      options: { arch: 'a' },
      flag: '--arch',
    })).resolves.toBe('A')

    await expect(askChoice('arch', {
      choices: ['A', 'R', 'X'],
      options: { arch: 'Z' },
      flag: '--arch',
    })).rejects.toBeInstanceOf(MissingDecisionError)
  })

  test('askChoice falla claro en no interactivo sin decisión', async () => {
    await expect(askChoice('arch', {
      choices: ['A', 'R', 'X'],
      options: { nonInteractive: true },
      flag: '--arch <A|R|X>',
      message: 'elige',
    })).rejects.toThrow(/--arch <A\|R\|X>/)
  })

  test('askChoice no inventa defaults en no interactivo', async () => {
    await expect(askChoice('integrations', {
      choices: ['C', 'S', 'X'],
      options: { nonInteractive: true },
      flag: '--integrations',
    })).rejects.toThrow(/--integrations/)
  })

  test('askConfirm parsea flags y no inventa defaults', async () => {
    await expect(askConfirm('createTcs', {
      options: { createTcs: 'n' },
    })).resolves.toBe(false)

    await expect(askConfirm('createTcs', {
      options: { nonInteractive: true },
      flag: '--create-tcs',
    })).rejects.toThrow(/--create-tcs/)
  })

  test('askConfirm no asume sí para merge sin flag', async () => {
    await expect(askConfirm('confirmMerge', {
      options: { nonInteractive: true },
      flag: '--confirm-merge',
    })).rejects.toThrow(/--confirm-merge/)
  })

  test('askInput lee flag y falla si falta en no interactivo', async () => {
    await expect(askInput('exemptReason', {
      options: { exemptReason: 'ticket solo documentación' },
    })).resolves.toBe('ticket solo documentación')

    await expect(askInput('exemptReason', {
      options: { nonInteractive: true },
      flag: '--exempt-reason',
    })).rejects.toThrow(/--exempt-reason/)
  })

  test('askConfirm sin menú conserva las opciones para el checkpoint', async () => {
    const orig = process.stdin.isTTY
    Object.defineProperty(process.stdin, 'isTTY', { value: undefined, configurable: true })
    try {
      await expect(askConfirm('approveMatrix', {
        message: '¿Apruebas la matriz?',
        flag: '--approve-matrix',
        checkpoint: { artifact: 'progress/PROJ-1/qa_matrix.md', summary: '2 tests' },
      })).rejects.toMatchObject({
        name: 'InteractiveRequiredError',
        flag: '--approve-matrix',
        choices: [
          { value: true, label: 'Sí' },
          { value: false, label: 'No' },
        ],
        checkpoint: {
          decision: 'approveMatrix',
          artifact: 'progress/PROJ-1/qa_matrix.md',
          summary: '2 tests',
        },
      })
    } finally {
      Object.defineProperty(process.stdin, 'isTTY', { value: orig, configurable: true })
    }
  })

  test('printCheckpoint emite resumen y una línea de máquina', () => {
    const lines = []
    const orig = console.log
    console.log = (...args) => lines.push(args.join(' '))
    try {
      printCheckpoint({
        gate: 'Gate docs',
        decision: 'approveMatrix',
        flag: '--approve-matrix',
        question: '¿Apruebas la matriz?',
        summary: '2 tests (1 auto + 1 manual) | 3 checks',
        artifact: 'progress/PROJ-1/qa_matrix.md',
        choices: [{ value: true, label: 'Aprobar' }, { value: false, label: 'Rechazar' }],
      })
    } finally {
      console.log = orig
    }

    const text = lines.join('\n')
    expect(text).toContain('⏸ Checkpoint humano — Gate docs')
    expect(text).toContain('Artefacto: progress/PROJ-1/qa_matrix.md')
    expect(text).toContain('Aprobar')
    expect(text).toContain('HARNESS_HUMAN_CHECKPOINT ')
    const machine = lines.find(line => line.startsWith('HARNESS_HUMAN_CHECKPOINT '))
    const payload = JSON.parse(machine.slice('HARNESS_HUMAN_CHECKPOINT '.length))
    expect(payload).toMatchObject({
      gate: 'Gate docs',
      decision: 'approveMatrix',
      flag: '--approve-matrix',
      exit: 3,
    })
  })

  test('H11: printPendingCheckpoint emite payload machine-readable', () => {
    const lines = []
    const orig = console.log
    try {
      console.log = (...args) => lines.push(args.join(' '))
      printPendingCheckpoint({
        ticketId: 'P-1',
        reason: 'review_pending',
        decision: 'reviewer',
        artifact: 'progress/P-1/review.json',
      })
    } finally {
      console.log = orig
    }
    const machine = lines.find(line => line.startsWith('HARNESS_PENDING_CHECKPOINT '))
    expect(machine).toBeTruthy()
    const payload = JSON.parse(machine.slice('HARNESS_PENDING_CHECKPOINT '.length))
    expect(payload).toMatchObject({
      status: 'pending',
      ticketId: 'P-1',
      reason: 'review_pending',
      decision: 'reviewer',
      exit: 2,
    })
  })
})
