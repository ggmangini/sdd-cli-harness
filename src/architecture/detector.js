import fsExtra from 'fs-extra'
const { pathExists, readFile, writeFile } = fsExtra
import { join } from 'path'
import { readDiscoverySummary } from '../discovery/validator.js'
import { appendHistory, writeCurrent, SESSION_BEHAVIOR } from '../state/progress.js'
import chalk from 'chalk'

// ─── Architectural impact signals ─────────────────────────────────────────────

const ARCH_SIGNALS = [
  { pattern: /nueva integración externa|new external integration/i, signal: 'New external integration' },
  { pattern: /cambia(n)? interfaz|changes? (module |)interface/i, signal: 'Module interface change' },
  { pattern: /nuevo patrón|new pattern/i, signal: 'New architectural pattern' },
  { pattern: /nueva capa|nueva base de datos|new (layer|database|service)/i, signal: 'New layer or service' },
  { pattern: /websocket|graphql|event.driven|message.queue/i, signal: 'New protocol or messaging paradigm' },
  { pattern: /micro.?service|monolith|serverless/i, signal: 'Architecture style change' },
]

// Contextos operacionales: si la línea donde aparece la señal habla de esto,
// NO es impacto arquitectónico (caso real: "new service" dentro de un runbook
// de backup/restore disparaba el loop del arquitecto).
const OPERATIONAL_EXCLUSIONS = /backup|restore|runbook|operacional|operativo|operations|deploy|despliegue|restart|reinicio|rollback|monitoreo|monitoring|observabilidad|service account|cuenta de servicio|credential|password|secret|certificado|certificate|dns|firewall|vpn|patch|upgrade de versión menor|cron|schedule|horario/i

// Puro y testeable: detecta señales solo cuando aparecen fuera de contexto
// operacional. Una señal mencionada únicamente en líneas operacionales se
// descarta (falso positivo).
export function detectSignals(content) {
  const lines = (content ?? '').split('\n')
  const found = []
  for (const { pattern, signal } of ARCH_SIGNALS) {
    const hits = lines.filter(line => pattern.test(line))
    if (hits.length === 0) continue
    const architectural = hits.filter(line => !OPERATIONAL_EXCLUSIONS.test(line))
    if (architectural.length > 0) found.push(signal)
  }
  return found
}

// ─── Detect architectural impact from discovery summary ───────────────────────

export async function detectArchitecturalImpact(ticketId, cwd = process.cwd()) {
  const summary = await readDiscoverySummary(ticketId, cwd)
  if (!summary) return { hasImpact: false, signals: [], advisorySignals: [] }

  // La declaración estructurada es la fuente de verdad (CLI-04). Un
  // arch_impact:false explícito nunca cae al escaneo de prosa.
  if (summary.arch_impact === true) {
    return {
      hasImpact: true,
      signals: (Array.isArray(summary.arch_signals) && summary.arch_signals.length > 0)
        ? summary.arch_signals
        : ['Agent flagged architectural impact'],
      advisorySignals: [],
    }
  }
  if (summary.arch_impact === false) {
    return { hasImpact: false, signals: [], advisorySignals: [] }
  }
  const declared = Array.isArray(summary.arch_signals) ? summary.arch_signals.filter(Boolean) : []
  if (declared.length > 0) {
    return { hasImpact: true, signals: declared, advisorySignals: [] }
  }

  // Solo JSON legacy sin declaración: la heurística de prosa queda advisory y
  // no dispara el flujo del arquitecto por sí sola.
  const mdPath = join(cwd, 'progress', ticketId, 'discovery.md')
  if (!await pathExists(mdPath)) return { hasImpact: false, signals: [], advisorySignals: [] }
  const content = await readFile(mdPath, 'utf8')
  return { hasImpact: false, signals: [], advisorySignals: detectSignals(content) }
}

// ─── Request architect diff ───────────────────────────────────────────────────

export async function requestArchitectDiff(ticketId, signals, cwd = process.cwd()) {
  
  const instructions = `# Architecture Change Request: ${ticketId}

## Detected Signals
${signals.map(s => `- ${typeof s === 'string' ? s : s.signal ?? JSON.stringify(s)}`).join('\n')}


## Instructions
1. Read the discovery output: \`progress/${ticketId}/discovery.md\`
2. Read the full architecture: \`docs/architecture.md\`
3. Identify exactly what needs to change
4. Write a specific diff to: \`progress/${ticketId}/arch_diff.md\`

Format of arch_diff.md (rationale, not a patch):
\`\`\`
# Architecture Diff: ${ticketId}

## Rationale
{why this change is needed}

## Changes
{qué secciones de docs/architecture.md cambian y por qué}

## Impact
{riesgos, migraciones o compatibilidad}
\`\`\`

Edita \`docs/architecture.md\` directamente en la branch del ticket. No escribas
un parche \`Section Affected/Remove/Add\`: el CLI no interpreta parches. El
archivo \`arch_diff.md\` es el racional humano y el lugar del work item, no una
instrucción de aplicación.

Only propose minimal, surgical changes. Do NOT rewrite sections unrelated to
the ticket.

If the project considers that this change needs a real US/Task, add this
machine-readable block to \`arch_diff.md\` (leave the decisions in \`null\`:
the leader asks the human):

\`\`\`html
<!-- harness:arch-work-item
{
  "create": null,
  "harness_ready": null,
  "type": "Task",
  "summary": "Arquitectura: ...",
  "description": "...",
  "acceptance": "...",
  "related_ticket": "<ticketId>",
  "parent_feature": "<parent feature key>"
}
-->
\`\`\`

If the change is simple, omit the block and the CLI will only comment on the
parent ticket. Do not create the ticket yourself.

Rules enforced by the CLI:
- You edit \`docs/architecture.md\` directly on the ticket branch; the CLI does
  not apply a patch.
- \`arch_diff.md\` must contain the rationale; it is an artifact, not a patch.
- Do not write on main. The ticket branch is the only place for the change.
- The human approves the actual \`docs/architecture.md\` diff.
`

  await writeCurrent(SESSION_BEHAVIOR + instructions, cwd)
  await appendHistory(`Architect diff requested for ${ticketId} (signals: ${signals.join(', ')})`, cwd)

  console.log(chalk.yellow('\n→ Architecture diff instructions written.'))
  console.log(chalk.gray('  Run the Architect agent in your IDE to propose the diff.'))
  console.log(chalk.gray(`  Expected output: progress/${ticketId}/arch_diff.md\n`))
}

