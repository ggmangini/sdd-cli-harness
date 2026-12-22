import inquirer from 'inquirer'
import { isAgentLed } from '../agents/runner.js'

// ─── Decisiones humanas ──────────────────────────────────────────────────────
// El CLI no decide por el humano. Cuando una decisión no viene por flag o
// variable de entorno, emite una ficha de checkpoint para que el agente la
// presente con el menú `question` de OpenCode. La terminal directa sigue
// funcionando con inquirer, pero no es el canal que diseña el flujo.

export const HUMAN_CHECKPOINT_EXIT = 3

export class MissingDecisionError extends Error {
  constructor(flag, message) {
    super(
      `Decisión requerida: falta ${flag}` +
      (message ? ` — ${message}` : '')
    )
    this.name = 'MissingDecisionError'
    this.flag = flag
  }
}

export class InteractiveRequiredError extends Error {
  constructor(flag, question, {
    choices,
    promptDefault,
    kind = 'choice',
    checkpoint,
  } = {}) {
    super(
      question
        ? `Checkpoint humano${flag ? ` (${flag})` : ''}: ${question}`
        : `Checkpoint humano pendiente${flag ? ` (${flag})` : ''}`
    )
    this.name = 'InteractiveRequiredError'
    this.flag = flag
    this.question = question
    this.choices = choices
    this.promptDefault = promptDefault
    this.kind = kind
    this.checkpoint = checkpoint
  }
}

export function isNoWait(options = {}) {
  return options.wait === false
}

export function isNonInteractive(options = {}) {
  if (options.nonInteractive === true) return true
  return String(process.env.HARNESS_NONINTERACTIVE ?? '').toLowerCase() === '1'
}

export function hasInteractiveTTY() {
  const stdin = process.stdin
  const stdout = process.stdout
  if (!stdin?.isTTY || !stdout?.isTTY) return false
  if (stdin.readable === false || stdin.readableEnded === true) return false
  if (process.env.CI) return false
  if (String(process.env.HARNESS_NONINTERACTIVE ?? '').toLowerCase() === '1') return false
  return true
}

export const DEFAULT_PROMPT_TIMEOUT_MS = 120000
export const MIN_PROMPT_TIMEOUT_MS = 30000
export const MAX_PROMPT_TIMEOUT_MS = 300000

// El timeout es una red de seguridad para pseudo-TTY. No se autoaprende y no
// lo configura el agente: default fijo, override de test/CI clampeado.
export function promptTimeoutMs() {
  const raw = Number(process.env.HARNESS_PROMPT_TIMEOUT_MS)
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_PROMPT_TIMEOUT_MS
  return Math.min(MAX_PROMPT_TIMEOUT_MS, Math.max(MIN_PROMPT_TIMEOUT_MS, raw))
}

export class PromptTimeoutError extends Error {
  constructor(timeoutMs) {
    super(`No se recibió respuesta en ${timeoutMs} ms`)
    this.name = 'PromptTimeoutError'
    this.timeoutMs = timeoutMs
  }
}

export class InteractiveTimeoutError extends InteractiveRequiredError {
  constructor(flag, question, options = {}) {
    super(flag, question, options)
    // Mismo name que InteractiveRequiredError: los catch existentes ya
    // imprimen el checkpoint y salen 3. reason distingue el timeout.
    this.name = 'InteractiveRequiredError'
    this.reason = 'timeout'
    this.timeoutMs = options.timeoutMs ?? null
  }
}

export async function promptWithTimeout(questions, {
  timeoutMs = promptTimeoutMs(),
  prompt = inquirer.prompt,
} = {}) {
  return new Promise((resolve, reject) => {
    let settled = false
    let p
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try { p?.ui?.close?.() } catch { /* limpieza best-effort */ }
      try { process.stdin.pause() } catch { /* sin stdin */ }
      reject(new PromptTimeoutError(timeoutMs))
    }, timeoutMs)

    try {
      p = prompt(questions)
    } catch (err) {
      settled = true
      clearTimeout(timer)
      reject(err)
      return
    }
    Promise.resolve(p).then(
      value => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      },
      err => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(err)
      }
    )
  })
}

async function interactivePrompt(questions, {
  flag,
  message,
  choices,
  promptDefault,
  kind,
  checkpoint,
  timeoutMs = promptTimeoutMs(),
  prompt,
} = {}) {
  try {
    return await promptWithTimeout(questions, { timeoutMs, prompt })
  } catch (err) {
    if (err?.name === 'PromptTimeoutError') {
      throw new InteractiveTimeoutError(flag, message, {
        choices,
        promptDefault,
        kind,
        checkpoint,
        timeoutMs: err.timeoutMs,
      })
    }
    throw err
  }
}

export function decisionEnvName(name) {
  return 'HARNESS_' + String(name).replace(/[A-Z]/g, c => '_' + c).toUpperCase()
}

// Puro: busca la decisión en options y luego en el entorno. No imprime ni
// pregunta. Exportado para tests.
export function readDecision(name, options = {}, envName) {
  if (Object.prototype.hasOwnProperty.call(options, name)) {
    const value = options[name]
    if (value !== undefined) return { found: true, value, source: 'option' }
  }
  const env = envName ?? decisionEnvName(name)
  const raw = process.env[env]
  if (raw !== undefined && raw !== '') return { found: true, value: raw, source: 'env' }
  return { found: false }
}

export function hasDecision(name, options = {}, envName) {
  return readDecision(name, options, envName).found
}

export function parseBoolean(value, fallback = undefined) {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  const s = String(value ?? '').trim().toLowerCase()
  if (['1', 'true', 'yes', 'y', 's', 'si', 'sí'].includes(s)) return true
  if (['0', 'false', 'no', 'n'].includes(s)) return false
  return fallback
}

function allowedValues(choices) {
  return (choices ?? []).map(c => (typeof c === 'string' ? c : c.value))
}

function normalizeChoice(raw, allowed) {
  const value = String(raw).trim()
  const exact = allowed.find(v => String(v) === value)
  if (exact !== undefined) return exact
  return allowed.find(v => String(v).toLowerCase() === value.toLowerCase())
}

function normalizeChoiceLabel(choice) {
  if (typeof choice === 'string') return { value: choice, label: choice }
  return {
    value: choice.value,
    label: choice.label ?? choice.name ?? String(choice.value),
  }
}

function checkpointChoices(choices, promptDefault) {
  if (Array.isArray(choices) && choices.length > 0) {
    return choices.map(normalizeChoiceLabel)
  }
  if (promptDefault !== undefined) {
    return [
      { value: true, label: 'Sí' },
      { value: false, label: 'No' },
    ]
  }
  return []
}

function checkpointPayload({
  gate,
  decision,
  flag,
  question,
  choices,
  default: defaultValue,
  artifact,
  summary,
  kind = 'choice',
}) {
  return {
    gate: gate ?? 'checkpoint',
    decision: decision ?? null,
    flag: flag ?? null,
    kind,
    question: question ?? null,
    choices: checkpointChoices(choices, defaultValue),
    default: defaultValue ?? null,
    artifact: artifact ?? null,
    summary: summary ?? null,
  }
}

// Ficha única de checkpoint. Es la misma para cualquier comando: el agente
// lee el resumen, abre `question` con las opciones y re-corre con la flag.
export function printCheckpoint(info = {}) {
  const payload = checkpointPayload(info)
  console.log('')
  console.log(`⏸ Checkpoint humano — ${payload.gate}`)
  if (payload.question) console.log(`  ${payload.question}`)
  if (payload.summary) console.log(`  Resumen: ${payload.summary}`)
  if (payload.artifact) console.log(`  Artefacto: ${payload.artifact}`)
  if (payload.choices.length > 0) {
    console.log('  Opciones:')
    for (const choice of payload.choices) console.log(`    - ${choice.label}`)
  } else if (payload.kind === 'input') {
    console.log('  Respuesta: texto libre')
  }
  if (payload.default !== null && payload.default !== undefined) {
    console.log(`  Default: ${payload.default === true ? 'sí' : payload.default === false ? 'no' : payload.default}`)
  }
  if (payload.flag) console.log(`  Aplicar: ${payload.flag}`)
  console.log('  Decisión: menú de OpenCode; el comando se re-ejecuta con la opción elegida.')
  console.log(`HARNESS_HUMAN_CHECKPOINT ${JSON.stringify({ ...payload, exit: HUMAN_CHECKPOINT_EXIT })}`)
  console.log('')
}

export function printCheckpointFromError(err, context = {}) {
  if (err?.name !== 'InteractiveRequiredError') return false
  const cp = err.checkpoint ?? {}
  printCheckpoint({
    gate: cp.gate ?? context.gate,
    decision: cp.decision ?? err.flag,
    flag: cp.flag ?? err.flag,
    question: cp.question ?? err.question,
    choices: cp.choices ?? err.choices,
    default: cp.default ?? err.promptDefault,
    artifact: cp.artifact ?? context.artifact,
    summary: cp.summary ?? context.summary,
    kind: cp.kind ?? err.kind,
  })
  return true
}

// H11: `exit 2` sigue existiendo por compatibilidad, pero el consumidor puede
// distinguir la causa por `reason` sin parsear texto humano.
export function printPendingCheckpoint(payload = {}) {
  const data = {
    status: 'pending',
    ...payload,
    at: new Date().toISOString(),
    exit: 2,
  }
  console.log(`HARNESS_PENDING_CHECKPOINT ${JSON.stringify(data)}`)
  return data
}

export async function askChoice(name, {
  message,
  choices,
  options = {},
  flag = `--${name}`,
  envName,
  checkpoint,
  timeoutMs = promptTimeoutMs(),
  prompt,
} = {}) {
  const decision = readDecision(name, options, envName)
  if (decision.found) {
    const allowed = allowedValues(choices)
    const value = normalizeChoice(decision.value, allowed)
    if (value === undefined) {
      throw new MissingDecisionError(
        flag,
        `Valor "${decision.value}" inválido. Válidos: ${allowed.join(', ')}`
      )
    }
    return value
  }
  if (isNonInteractive(options)) {
    throw new MissingDecisionError(flag, message)
  }
  if (isAgentLed() || !hasInteractiveTTY()) {
    throw new InteractiveRequiredError(flag, message, {
      choices,
      kind: 'choice',
      checkpoint: { decision: name, ...checkpoint },
    })
  }
  const { value } = await interactivePrompt([{
    type: 'list', name: 'value', message, choices,
  }], {
    flag, message, choices, kind: 'choice',
    prompt, timeoutMs,
    checkpoint: { decision: name, ...checkpoint },
  })
  return value
}

export async function askConfirm(name, {
  message,
  options = {},
  flag = `--${name}`,
  promptDefault = false,
  envName,
  checkpoint,
  timeoutMs = promptTimeoutMs(),
  prompt,
} = {}) {
  const decision = readDecision(name, options, envName)
  if (decision.found) {
    const parsed = parseBoolean(decision.value, undefined)
    if (parsed === undefined) {
      throw new MissingDecisionError(flag, `Valor "${decision.value}" inválido; usa y/n`)
    }
    return parsed
  }
  if (isNonInteractive(options)) {
    throw new MissingDecisionError(flag, message)
  }
  if (isAgentLed() || !hasInteractiveTTY()) {
    throw new InteractiveRequiredError(flag, message, {
      choices: [
        { value: true, label: 'Sí' },
        { value: false, label: 'No' },
      ],
      promptDefault,
      kind: 'confirm',
      checkpoint: { decision: name, ...checkpoint },
    })
  }
  const { value } = await interactivePrompt([{
    type: 'confirm', name: 'value', message, default: promptDefault,
  }], {
    flag, message, promptDefault, kind: 'confirm',
    prompt, timeoutMs,
    choices: [{ value: true, label: 'Sí' }, { value: false, label: 'No' }],
    checkpoint: { decision: name, ...checkpoint },
  })
  return value
}

export async function askInput(name, {
  message,
  options = {},
  flag = `--${name}`,
  promptDefault,
  validate,
  envName,
  checkpoint,
  timeoutMs = promptTimeoutMs(),
  prompt,
} = {}) {
  const decision = readDecision(name, options, envName)
  if (decision.found) {
    const value = String(decision.value)
    if (validate && validate(value) !== true) {
      throw new MissingDecisionError(flag, 'Valor inválido')
    }
    return value
  }
  if (isNonInteractive(options)) {
    throw new MissingDecisionError(flag, message)
  }
  if (isAgentLed() || !hasInteractiveTTY()) {
    throw new InteractiveRequiredError(flag, message, {
      choices: [],
      promptDefault,
      kind: 'input',
      checkpoint: { decision: name, ...checkpoint },
    })
  }
  const { value } = await interactivePrompt([{
    type: 'input', name: 'value', message, default: promptDefault, validate,
  }], {
    flag, message, promptDefault, kind: 'input', choices: [],
    prompt, timeoutMs,
    checkpoint: { decision: name, ...checkpoint },
  })
  return value
}
