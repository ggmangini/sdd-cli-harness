import fsExtra from 'fs-extra'
import { join, dirname } from 'path'
import { readFileSync } from 'fs'

const { readFile, writeFile, ensureDir, pathExists } = fsExtra

export const WATCHDOG_POLICY = join('.harness', 'runtime', 'watchdog-policy.mjs')
export const OPENCODE_PLUGIN = join('.opencode', 'plugins', 'harness-watchdog', 'index.js')
export const CLAUDE_HOOK = join('.claude', 'hooks', 'harness-tool-event.mjs')
export const CLAUDE_QUESTION_HOOK = join('.claude', 'hooks', 'harness-question-guard.mjs')
export const QUESTION_PLUGIN = join('.opencode', 'plugins', 'harness-questions', 'index.js')
export const QUESTION_LIB = join('.opencode', 'plugins', 'harness-questions', 'questions.mjs')
export const QUESTION_CONTRACT = join('.opencode', 'plugins', 'harness-questions', 'question-contract.mjs')
const QUESTION_PLUGIN_CONTENT = readFileSync(new URL('./assets/harness-questions-plugin.mjs', import.meta.url), 'utf8')
const QUESTION_LIB_CONTENT = readFileSync(new URL('./assets/harness-questions-lib.mjs', import.meta.url), 'utf8')
// Una sola fuente de verdad: el mismo contrato puro que usa el CLI.
const QUESTION_CONTRACT_CONTENT = readFileSync(new URL('../state/questionContract.js', import.meta.url), 'utf8')
const CLAUDE_SETTINGS = join('.claude', 'settings.json')

// Política pura, generada en el proyecto. El plugin la importa y los tests
// pueden cargarla sin depender de OpenCode.
const WATCHDOG_POLICY_CONTENT = `export function createWatchdogPolicy({
  queueTimeoutMs = 120000,
  mode = "observe",
  maxInterrupts = 1,
  cooldownMs = 10 * 60 * 1000,
  now = () => Date.now(),
} = {}) {
  const pending = new Map()
  const settled = new Set()
  const interrupts = new Map()
  const stats = { observed: 0, started: 0, finished: 0, interrupts: 0, circuitOpen: 0, ignored: 0 }

  const key = (event) => {
    const call = event?.callID ?? event?.toolCallID ?? event?.id ?? event?.tool ?? "?"
    return (event?.sessionID ?? "?") + ":" + call
  }
  const prune = () => { if (settled.size > 2000) settled.clear() }

  function onQueued(event, at = now()) {
    const k = key(event)
    if (!event?.sessionID) { stats.ignored++; return { action: "ignore", reason: "no-session" } }
    if (settled.has(k) || pending.has(k)) { stats.ignored++; return { action: "ignore", reason: "duplicate-or-late" } }
    pending.set(k, { sessionID: event.sessionID, callID: event.callID, tool: event.tool, queuedAt: at })
    stats.observed++
    return { action: "tracked", key: k }
  }

  function onStarted(event, at = now()) {
    const k = key(event)
    settled.add(k); prune()
    const item = pending.get(k)
    pending.delete(k)
    if (!item) { stats.ignored++; return { action: "ignore", reason: "no-pending" } }
    stats.started++
    return { action: "started", key: k, queueMs: at - item.queuedAt }
  }

  function onFinished(event) {
    const k = key(event)
    settled.add(k); prune()
    pending.delete(k)
    stats.finished++
    return { action: "cleared", key: k }
  }

  function check(at = now()) {
    const expired = [...pending.values()].filter(item => at - item.queuedAt >= queueTimeoutMs)
    if (expired.length === 0) return { action: "none" }
    const sessionID = expired[0].sessionID
    if (mode !== "enforce") return { action: "observe", sessionID, expired }

    const recent = (interrupts.get(sessionID) ?? []).filter(t => at - t < cooldownMs)
    interrupts.set(sessionID, recent)
    if (recent.length >= maxInterrupts) {
      stats.circuitOpen++
      return { action: "circuit_open", sessionID, expired }
    }
    recent.push(at)
    interrupts.set(sessionID, recent)
    stats.interrupts++
    return { action: "interrupt", sessionID, expired }
  }

  return { onQueued, onStarted, onFinished, check, stats: () => ({ ...stats, pending: pending.size }) }
}
`

const OPENCODE_PLUGIN_CONTENT = `import { Plugin } from "@opencode/plugin"
import { appendFile, mkdir } from "node:fs/promises"
import { join } from "node:path"
import { createWatchdogPolicy } from "../../../.harness/runtime/watchdog-policy.mjs"

// Instalado por harness-sdd-cli. Aplica límites a shell tools de OpenCode,
// registra telemetría y (opt-in) vigila colas de tools por eventos.
const STATIC_MS = 60 * 1000
const DB_API_MS = 120 * 1000
const HEAVY_MS = 180 * 1000

function timeoutFor(command) {
  const cmd = String(command || "")
  if (/(migrat|build|install|npm\\s+(i|ci|install)|yarn|pnpm|docker)/i.test(cmd)) return HEAVY_MS
  if (/(psql|pg_isready|postgres|mysql|sqlite3?|curl|wget|https?|playwright|puppeteer|selenium|api)/i.test(cmd)) return DB_API_MS
  if (/(cat|ls|dir|grep|rg|git\\s+(status|diff|log|show|rev-parse)|echo|printf|node\\s+(-e|--eval))/i.test(cmd)) return STATIC_MS
  return HEAVY_MS
}

function normalizeToolEvent(event) {
  const type = String(event?.type || "")
  const props = event?.properties || event?.data || event?.payload || event || {}
  const sessionID = props.sessionID || props.session_id || props.session?.id
  const callID = props.callID || props.callId || props.toolCallID || props.tool_call_id || props.id
  const tool = props.tool || props.toolName || props.name
  const status = String(props.status || props.state?.status || "").toLowerCase()
  if (!/tool/i.test(type) && !tool) return { kind: "unknown" }
  if (/pending|queued|requested/.test(status) || /tool\\.(call|request|queue)/i.test(type)) return { kind: "queued", sessionID, callID, tool }
  if (/running|started|executing/.test(status) || /tool\\.(start|execut)/i.test(type)) return { kind: "started", sessionID, callID, tool }
  if (/completed|failed|error|cancel/.test(status) || /tool\\.(complete|finish|error|fail)/i.test(type)) return { kind: "finished", sessionID, callID, tool }
  return { kind: "unknown", type }
}

export default Plugin.define({
  id: "harness-watchdog",
  async setup(ctx) {
    const dir = join(ctx.location.directory, ".harness", "telemetry")
    const file = join(dir, "tools.jsonl")
    await mkdir(dir, { recursive: true }).catch(() => {})
    const record = (entry) => appendFile(
      file,
      JSON.stringify({ ts: new Date().toISOString(), source: "opencode-plugin", ...entry }) + "\\n",
      "utf8",
    ).catch(() => {})

    if (process.env.HARNESS_WATCHDOG_DISABLE === "1") {
      await record({ phase: "watchdog.disabled" })
      return
    }

    const missing = []
    if (!ctx.event?.subscribe) missing.push("event.subscribe")
    if (!ctx.tool?.hook) missing.push("tool.hook")
    if (!ctx.shell?.hook) missing.push("shell.hook")
    if (typeof ctx.session?.interrupt !== "function") missing.push("session.interrupt")
    if (missing.length > 0) {
      await record({ phase: "watchdog.degraded", missing })
      return
    }

    const mode = process.env.HARNESS_WATCHDOG_MODE === "enforce" ? "enforce" : "observe"
    const queueTimeoutMs = Number(process.env.HARNESS_QUEUE_TIMEOUT_MS) || 120000
    const policy = createWatchdogPolicy({ mode, queueTimeoutMs })
    await record({ phase: "watchdog.ready", mode, queueTimeoutMs })

    await ctx.tool.hook("execute.before", (event) => {
      const res = policy.onStarted(event)
      void record({ phase: "tool.before", tool: event.tool, sessionID: event.sessionID, ...res })
    })
    await ctx.tool.hook("execute.after", (event) => {
      const res = policy.onFinished(event)
      void record({ phase: "tool.after", tool: event.tool, status: event.status, sessionID: event.sessionID, ...res })
    })
    await ctx.shell.hook("create.before", (event) => {
      const max = timeoutFor(event.command)
      const current = Number(event.timeout) || max
      event.timeout = Math.min(current, max)
      void record({ phase: "shell.before", command: event.command, cwd: event.cwd, timeout: event.timeout })
    })

    const controller = new AbortController()
    const reported = new Set()
    const reportKey = (decision) => decision.expired
      .map(item => (item.sessionID || "?") + ":" + (item.callID || item.tool || "?"))
      .join("|")

    const timer = setInterval(() => {
      const decision = policy.check()
      if (decision.action === "none") return
      const k = reportKey(decision)
      if (reported.has(k)) return
      reported.add(k)
      void record({ phase: "watchdog.check", ...decision })
      if (decision.action === "interrupt") {
        void ctx.session.interrupt({ sessionID: decision.sessionID, resume: false })
          .catch((err) => record({ phase: "watchdog.interrupt_failed", error: String(err?.message || err) }))
      }
    }, 1000)

    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
          const normalized = normalizeToolEvent(event)
          if (normalized.kind === "queued") {
            const res = policy.onQueued(normalized)
            void record({ phase: "tool.queued", tool: normalized.tool, sessionID: normalized.sessionID, ...res })
          } else if (normalized.kind === "started") {
            policy.onStarted(normalized)
          } else if (normalized.kind === "finished") {
            policy.onFinished(normalized)
          }
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          void record({ phase: "watchdog.event_stream_failed", error: String(err?.message || err) })
        }
      }
    })()

    return () => {
      clearInterval(timer)
      controller.abort()
    }
  },
})
`

const CLAUDE_HOOK_CONTENT = `import { appendFile, mkdir } from "node:fs/promises"
import { join } from "node:path"

// Instalado por harness-sdd-cli. Claude Code pasa el evento por stdin.
const phase = process.argv[2] || "event"
let raw = ""
for await (const chunk of process.stdin) raw += chunk
let payload = {}
try { payload = raw ? JSON.parse(raw) : {} } catch { /* evento no JSON */ }
const dir = join(process.cwd(), ".harness", "telemetry")
await mkdir(dir, { recursive: true }).catch(() => {})
await appendFile(
  join(dir, "tools.jsonl"),
  JSON.stringify({ ts: new Date().toISOString(), source: "claude-hook", phase, ...payload }) + "\\n",
  "utf8",
).catch(() => {})
`

const CLAUDE_QUESTION_HOOK_CONTENT = `let raw = ""
for await (const chunk of process.stdin) raw += chunk
let input = {}
try { input = raw ? JSON.parse(raw) : {} } catch { /* sin JSON */ }
const isSubagent = Boolean(
  input.agent_type || input.agent_id || input.subagent_type ||
  process.env.CLAUDE_AGENT_ID || process.env.CLAUDE_SUBAGENT === "1"
)
const mode = process.argv[2] || "guard"
if (mode === "capture") {
  const toolName = String(input.tool_name || "")
  const question = String(
    input.tool_input?.question ??
    input.tool_input?.questions?.[0]?.question ??
    input.tool_input?.message ??
    ""
  ).trim()
  const rawAnswer =
    input.tool_response?.answer ??
    input.tool_response?.answers ??
    input.tool_response?.result ??
    input.result?.answer
  if (toolName === "AskUserQuestion" && question && rawAnswer !== undefined) {
    try {
      const { resolveTicket, upsertQuestion } = await import(
        "../../.opencode/plugins/harness-questions/questions.mjs"
      )
      const ticket = resolveTicket(process.cwd())
      if (ticket) {
        const answer = typeof rawAnswer === "string" ? rawAnswer : JSON.stringify(rawAnswer)
        await upsertQuestion(ticket, { title: question }, answer, process.cwd())
      }
    } catch { /* captura best-effort: nunca rompe el turno */ }
  }
  process.exit(0)
}
const toolName = String(input.tool_name || "")
const command = String(input.tool_input?.command ?? input.tool_input?.cmd ?? "")
const asksQuestion = toolName === "AskUserQuestion"
const questionCli = toolName === "Bash" && /\\bharness\\s+questions\\b/.test(command)
if (isSubagent && (asksQuestion || questionCli)) {
  console.log(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: asksQuestion
        ? "Only the leader asks. Write open_questions[] in your artifact and stop."
        : "Only the leader runs harness questions. Write open_questions[] in your artifact and stop.",
    },
  }))
}
`

const CLAUDE_HOOKS = [
  { event: 'PreToolUse', phase: 'before', matcher: 'Bash' },
  { event: 'PostToolUse', phase: 'after', matcher: 'Bash' },
  { event: 'PreToolUse', phase: null, matcher: 'AskUserQuestion', command: `node ${CLAUDE_QUESTION_HOOK.replace(/\\/g, '/')}` },
  // Captura best-effort de la respuesta del leader en Claude.
  { event: 'PostToolUse', phase: null, matcher: 'AskUserQuestion', command: `node ${CLAUDE_QUESTION_HOOK.replace(/\\/g, '/')} capture` },
  // También bloquea `harness questions` por Bash a subagentes: el permiso
  // `question` solo cubre la herramienta, no un comando de shell.
  { event: 'PreToolUse', phase: null, matcher: 'Bash', command: `node ${CLAUDE_QUESTION_HOOK.replace(/\\/g, '/')}` },
]

function hookCommand(phase) {
  return `node ${CLAUDE_HOOK.replace(/\\/g, '/')} ${phase}`
}

function mergeClaudeHooks(settings = {}) {
  const hooks = settings.hooks && typeof settings.hooks === 'object' ? settings.hooks : {}
  for (const entry of CLAUDE_HOOKS) {
    const { event, phase, matcher } = entry
    const current = Array.isArray(hooks[event]) ? hooks[event] : []
    const command = entry.command ?? hookCommand(phase)
    const exists = current.some(entry =>
      String(entry?.matcher ?? '') === String(matcher ?? '') &&
      Array.isArray(entry?.hooks) && entry.hooks.some(h => h?.command === command)
    )
    if (!exists) {
      current.push({
        matcher,
        hooks: [{ type: 'command', command, timeout: 5 }],
      })
    }
    hooks[event] = current
  }
  return { ...settings, hooks }
}

export function getOpenCodeWatchdogPlugin() {
  return OPENCODE_PLUGIN_CONTENT
}

export function getClaudeWatchdogHook() {
  return CLAUDE_HOOK_CONTENT
}

export function getWatchdogPolicySource() {
  return WATCHDOG_POLICY_CONTENT
}

export function getQuestionsPlugin() {
  return QUESTION_PLUGIN_CONTENT
}

export function getQuestionsLib() {
  return QUESTION_LIB_CONTENT
}

export function getQuestionsContract() {
  return QUESTION_CONTRACT_CONTENT
}

export function getClaudeQuestionHook() {
  return CLAUDE_QUESTION_HOOK_CONTENT
}

export async function ensureWatchdogArtifacts(cwd = process.cwd()) {
  const policyPath = join(cwd, WATCHDOG_POLICY)
  const pluginPath = join(cwd, OPENCODE_PLUGIN)
  const hookPath = join(cwd, CLAUDE_HOOK)
  const questionHookPath = join(cwd, CLAUDE_QUESTION_HOOK)
  const questionPluginPath = join(cwd, QUESTION_PLUGIN)
  const questionLibPath = join(cwd, QUESTION_LIB)
  const questionContractPath = join(cwd, QUESTION_CONTRACT)
  await ensureDir(dirname(policyPath))
  await ensureDir(dirname(pluginPath))
  await ensureDir(dirname(hookPath))
  await writeFile(policyPath, WATCHDOG_POLICY_CONTENT, 'utf8')
  await writeFile(pluginPath, OPENCODE_PLUGIN_CONTENT, 'utf8')
  await writeFile(hookPath, CLAUDE_HOOK_CONTENT, 'utf8')
  await writeFile(questionHookPath, CLAUDE_QUESTION_HOOK_CONTENT, 'utf8')
  await ensureDir(dirname(questionPluginPath))
  await writeFile(questionPluginPath, QUESTION_PLUGIN_CONTENT, 'utf8')
  await writeFile(questionLibPath, QUESTION_LIB_CONTENT, 'utf8')
  await writeFile(questionContractPath, QUESTION_CONTRACT_CONTENT, 'utf8')

  const settingsPath = join(cwd, CLAUDE_SETTINGS)
  let settings = {}
  if (await pathExists(settingsPath)) {
    try {
      settings = JSON.parse((await readFile(settingsPath, 'utf8')).replace(/^\uFEFF/, ''))
    } catch {
      // No pisar un settings inválido: el usuario lo arregla; el hook queda
      // escrito pero sin cablear.
      return { pluginPath, hookPath, questionHookPath, questionPluginPath, questionLibPath, questionContractPath, policyPath, settingsPath, settingsUpdated: false, invalidSettings: true }
    }
  }
  const merged = mergeClaudeHooks(settings)
  await writeFile(settingsPath, JSON.stringify(merged, null, 2) + '\n', 'utf8')
  return { pluginPath, hookPath, questionHookPath, questionPluginPath, questionLibPath, questionContractPath, policyPath, settingsPath, settingsUpdated: true, invalidSettings: false }
}

export async function checkWatchdogArtifacts(cwd = process.cwd()) {
  const missing = []
  const different = []
  for (const [rel, expected] of [
    [WATCHDOG_POLICY, WATCHDOG_POLICY_CONTENT],
    [OPENCODE_PLUGIN, OPENCODE_PLUGIN_CONTENT],
    [CLAUDE_HOOK, CLAUDE_HOOK_CONTENT],
    [CLAUDE_QUESTION_HOOK, CLAUDE_QUESTION_HOOK_CONTENT],
    [QUESTION_PLUGIN, QUESTION_PLUGIN_CONTENT],
    [QUESTION_LIB, QUESTION_LIB_CONTENT],
    [QUESTION_CONTRACT, QUESTION_CONTRACT_CONTENT],
  ]) {
    const file = join(cwd, rel)
    if (!await pathExists(file)) {
      missing.push(rel)
      continue
    }
    const current = await readFile(file, 'utf8').catch(() => '')
    if (current !== expected) different.push(rel)
  }

  const settingsPath = join(cwd, CLAUDE_SETTINGS)
  if (await pathExists(settingsPath)) {
    try {
      const settings = JSON.parse((await readFile(settingsPath, 'utf8')).replace(/^\uFEFF/, ''))
      for (const entry of CLAUDE_HOOKS) {
        const { event, phase, matcher } = entry
        const command = entry.command ?? hookCommand(phase)
        const wired = (settings.hooks?.[event] ?? []).some(entry =>
          String(entry?.matcher ?? '') === String(matcher ?? '') &&
          Array.isArray(entry?.hooks) && entry.hooks.some(h => h?.command === command)
        )
        if (!wired) different.push(`${CLAUDE_SETTINGS} (hook ${event} ${matcher ?? ''})`.trim())
      }
    } catch {
      different.push(CLAUDE_SETTINGS)
    }
  } else {
    missing.push(CLAUDE_SETTINGS)
  }

  return { missing, different }
}
