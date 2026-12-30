import { existsSync } from 'fs'
import { join } from 'path'
import { extractEARSLines } from '../jira/validator.js'
import { isMeasurableStatement } from './measurable.js'
import { resolveApplicableDecisions } from './decisions.js'
import { reconcileContracts } from './contracts.js'

export const SPEC_GENERATOR_VERSION = '2'

// ─── Generador determinístico de specs ────────────────────────────────────────
// Contrato: discovery.json trae la estructura (fields/functions/contracts/
// behavior/tasks). discovery.md es narrativa humana; el generador NO infiere
// archivos desde prosa. Lo que falte va a "Open question", sin inventar.

// Cuerpo de una sección ##. Se usa solo para narrativa (edge cases); los
// datos de máquina vienen de discovery.json.
export function sectionBody(md, header) {
  const lines = String(md ?? '').split('\n')
  const re = new RegExp(`^##\\s+(?:\\d+[.)]\\s*)?(?:${header})\\s*$`, 'i')
  const start = lines.findIndex(line => re.test(line))
  if (start === -1) return ''
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i])) { end = i; break }
  }
  return lines.slice(start + 1, end).join('\n').trim()
}

function asList(value) {
  return Array.isArray(value) ? value : []
}

function textOf(item) {
  if (typeof item === 'string') return item
  if (!item || typeof item !== 'object') return ''
  return item.signature ?? item.name ?? item.title ?? item.description ?? JSON.stringify(item)
}

function contractValueText(value) {
  if (typeof value === 'string') return value.trim()
  if (Array.isArray(value)) return value.map(item => contractValueText(item)).filter(Boolean).join('; ')
  if (value && typeof value === 'object') {
    return Object.entries(value)
      .map(([key, item]) => {
        const text = contractValueText(item)
        return text ? `${key}: ${text}` : ''
      })
      .filter(Boolean)
      .join('; ')
  }
  return ''
}

function contractText(item) {
  if (typeof item === 'string') return item.trim()
  if (!item || typeof item !== 'object') return ''
  const parts = [
    item.name,
    item.description,
    item.request,
    item.response,
    item.errors,
    item.invariants,
  ].map(value => contractValueText(value)).filter(Boolean)
  return parts.join(' — ')
}

function contractHasDetail(item) {
  if (typeof item === 'string') return item.trim().length > 0
  if (!item || typeof item !== 'object') return false
  return ['description', 'request', 'response', 'errors', 'invariants']
    .some(key => contractValueText(item[key]).length > 0)
}

function fieldText(field) {
  if (field && typeof field === 'object' && field.name && field.type) {
    return `${field.name} (${field.type})`
  }
  return textOf(field)
}

function taskFiles(tasks) {
  const out = []
  const seen = new Set()
  for (const task of tasks) {
    for (const raw of asList(task?.files)) {
      const file = String(raw ?? '').trim()
      if (file && !seen.has(file)) {
        seen.add(file)
        out.push(file)
      }
    }
  }
  return out
}

function behaviorStatement(item) {
  if (typeof item === 'string') return item.trim()
  if (!item || typeof item !== 'object') return ''
  return String(item.statement ?? item.description ?? item.name ?? item.title ?? '').trim()
}

function behaviorOriginalId(item) {
  if (!item || typeof item !== 'object') return ''
  return String(item.id ?? item.requirement_id ?? '').trim()
}

function behaviorSource(item) {
  if (!item || typeof item !== 'object') return ''
  return String(item.source ?? '').trim()
}

function behaviorMeasuredAt(item) {
  if (!item || typeof item !== 'object') return ''
  return String(item.measured_at ?? '').trim()
}

const BEHAVIOR_STATUSES = new Set(['active', 'deferred', 'conditional', 'out_of_scope'])
const INACTIVE_BEHAVIOR_STATUSES = new Set(['deferred', 'conditional', 'out_of_scope'])

function behaviorStatus(item) {
  if (!item || typeof item !== 'object') return 'active'
  const raw = String(item.status ?? 'active').trim().toLowerCase()
  return BEHAVIOR_STATUSES.has(raw) ? raw : 'active'
}

function behaviorReason(item) {
  if (!item || typeof item !== 'object') return ''
  return String(item.reason ?? '').trim()
}

function behaviorAppliesWhen(item) {
  if (!item || typeof item !== 'object') return ''
  return String(item.applies_when ?? '').trim()
}

function behaviorIsTraceable(item) {
  const statement = behaviorStatement(item)
  if (!statement) return false
  if (behaviorStatus(item) !== 'active') return true
  if (!isMeasurableStatement(statement)) return true
  return Boolean(behaviorSource(item)) && Boolean(behaviorMeasuredAt(item))
}

// Normaliza un statement para comparar un behavior con un EARS del ticket.
// No inventa equivalencias: solo ignora mayúsculas, el prefijo EARS y la
// puntuación final. Si no coincide, el behavior conserva su propio R3.
function normalizedStatement(statement) {
  return String(statement ?? '')
    .toLowerCase()
    .replace(/^(?:the\s+.+?\s+shall|shall)\s+/, '')
    .replace(/[.;:,]+$/, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function requirementResolves(ids, ref) {
  if (ids.has(ref)) return true
  return [...ids].some(id => id.startsWith(`${ref}.`))
}

// Un solo plan de requisitos alimenta requirements.md y tasks.md. Así las
// trazas solo pueden apuntar a IDs que existen, y un behavior que repite un
// AC del ticket se mapea a su R1 en vez de crear un R3 duplicado.
function buildRequirementContext({ descriptionText, discoveryJson, archSignalsApplied = false }) {
  const ears = extractEARSLines(descriptionText)
  const r1 = ears.map((statement, index) => ({ id: `R1.${index + 1}`, statement }))

  const signals = asList(discoveryJson?.arch_signals)
  const r2 = signals.length > 0 && !archSignalsApplied
    ? signals.map((signal, index) => ({ id: `R2.${index + 1}`, statement: signal }))
    : []

  const r1ByStatement = new Map()
  for (const item of r1) {
    const key = normalizedStatement(item.statement)
    if (key && !r1ByStatement.has(key)) r1ByStatement.set(key, item.id)
  }

  const behaviorMap = new Map()
  const r3 = []
  const openBehaviors = []
  const inactiveBehaviors = []
  const inactiveByOriginal = new Map()
  asList(discoveryJson?.behavior).forEach((item, index) => {
    const statement = behaviorStatement(item)
    const original = behaviorOriginalId(item)
    const status = behaviorStatus(item)
    if (!statement) {
      if (original) behaviorMap.set(original, 'open question')
      return
    }
    if (status !== 'active') {
      const entry = {
        original,
        index,
        statement,
        status,
        reason: behaviorReason(item),
        appliesWhen: behaviorAppliesWhen(item),
      }
      if (original) {
        behaviorMap.set(original, status)
        inactiveByOriginal.set(original, entry)
      }
      inactiveBehaviors.push(entry)
      return
    }
    if (!behaviorIsTraceable(item)) {
      if (original) behaviorMap.set(original, 'open question')
      openBehaviors.push({ original, index, statement })
      return
    }
    const repeated = r1ByStatement.get(normalizedStatement(statement))
    if (repeated) {
      if (original) behaviorMap.set(original, repeated)
      return
    }
    const id = `R3.${r3.length + 1}`
    if (original) behaviorMap.set(original, id)
    r3.push({
      id,
      original,
      statement,
      source: behaviorSource(item),
      measuredAt: behaviorMeasuredAt(item),
    })
  })

  const ids = new Set([
    ...r1.map(item => item.id),
    ...r2.map(item => item.id),
    ...r3.map(item => item.id),
  ])

  return {
    ears, r1, r2, r3, openBehaviors, inactiveBehaviors, inactiveByOriginal,
    behaviorMap, ids,
  }
}

// ─── requirements.md ──────────────────────────────────────────────────────────

function buildRequirements({ ticketId, summary, descriptionText, discoveryMd, discoveryJson, context, architectureText = '', sourceTexts = null }) {
  const lines = [`# Requirements: ${ticketId}`, ``, `## R1 — Criterios del ticket (${ticketId})`, ``]

  if (context.r1.length === 0) {
    lines.push(`- Open question: la descripción del ticket no contiene criterios EARS (THE SYSTEM SHALL). [generated]`, ``)
  } else {
    for (const item of context.r1) lines.push(`- ${item.id}: ${item.statement}`)
    lines.push(``)
  }

  // Si el arch_diff ya se aplicó en esta corrida, las señales de discovery
  // quedaron materializadas: no se vierten como requisitos R2 obsoletos.
  if (context.r2.length > 0) {
    lines.push(`## R2 — Restricciones arquitectónicas (discovery)`, ``)
    for (const item of context.r2) {
      lines.push(`- ${item.id}: THE SYSTEM SHALL respetar la restricción arquitectónica: ${item.statement}. Ver \`docs/architecture.md\`.`)
    }
    lines.push(``)
  }

  const fields = asList(discoveryJson?.fields)
  const functions = asList(discoveryJson?.functions)
  const contracts = asList(discoveryJson?.contracts)
  const discoveryRequirements = asList(discoveryJson?.requirements)
  const declaredBehaviors = asList(discoveryJson?.behavior)

  if (fields.length + functions.length + contracts.length +
      context.r3.length + context.openBehaviors.length + discoveryRequirements.length > 0) {
    lines.push(`## R3 — Comportamiento, campos y contratos (discovery)`, ``)
    for (const f of fields) lines.push(`- Campo: ${fieldText(f)}`)
    for (const f of functions) lines.push(`- Función: ${textOf(f)}`)
    for (const c of contracts) {
      // requirements debe llevar el cuerpo contractual, no solo el nombre:
      // description/request/response/errors son el contrato que se implementa.
      lines.push(`- Contrato: ${contractText(c)}`)
    }
    for (const item of context.r3) {
      lines.push(`- ${item.id}: ${item.statement}${item.original ? ` (behavior ${item.original})` : ''}`)
      if (item.source) lines.push(`  - source: ${item.source}`)
      if (item.measuredAt) lines.push(`  - measured_at: ${item.measuredAt}`)
    }
    for (const item of context.openBehaviors) {
      lines.push(
        `- Open question: behavior ${item.original || item.index + 1} es medible pero no declara ` +
        `source/measured_at: ${item.statement} [generated]`
      )
    }
    for (const r of discoveryRequirements) lines.push(`- Requisito de discovery: ${textOf(r)}`)
    lines.push(``)
  } else if (declaredBehaviors.length === 0) {
    lines.push(`## R3 — Comportamiento, campos y contratos (discovery)`, ``)
    lines.push(`- Open question: discovery.json no trae fields, functions, contracts, behavior ni requirements. [generated]`, ``)
  }

  if (context.inactiveBehaviors.length > 0) {
    lines.push(`## Requisitos no activos (no verificables)`, ``)
    for (const item of context.inactiveBehaviors) {
      const label = item.original || `behavior-${item.index + 1}`
      const statusLabel = item.status === 'out_of_scope' ? 'no aplica' : item.status
      const details = [`status: ${item.status}`]
      if (item.reason) details.push(`motivo: ${item.reason}`)
      if (item.appliesWhen) details.push(`aplica cuando: ${item.appliesWhen}`)
      lines.push(`- ${label} [${statusLabel}]: ${item.statement} — ${details.join('; ')}`)
    }
    lines.push(``)
  }

  // Solo ticket + discovery: citar todo docs/architecture.md mete ruido (todas las DA)
  // Solo decisiones estructuradas y aplicables. Prose no crea obligaciones.
  const decisionResolution = resolveApplicableDecisions(discoveryJson?.decisions ?? [], {
    architecture: architectureText,
    sources: sourceTexts,
    ticketId,
    files: taskFiles(asList(discoveryJson?.tasks)),
  })
  if (decisionResolution.applicable.length > 0) {
    lines.push(`## Decisiones aplicables`, ``)
    lines.push(decisionResolution.applicable
      .map(d => `- ${d.id} (source: \`${d.source}\`)`)
      .join('\n'))
    lines.push(``)
  }
  // Una decisión citada que no se puede verificar es una pregunta, no una
  // obligación silenciosa. Las vencidas/superseded se omiten sin abrir ruido.
  if (decisionResolution.invalid.length > 0) {
    lines.push(`## Decisiones citadas no verificables`, ``)
    for (const item of decisionResolution.invalid) {
      lines.push(`- Open question: decisión ${item.id} no aplicable (${item.reason}). [generated]`)
    }
    lines.push(``)
  }

  lines.push(`## Scope`, ``)
  lines.push(`- Alcance: ${summary ?? ticketId}`, ``)
  lines.push(`_Generado por harness spec desde ticket + discovery. Sin dato inventado._`, ``)
  return lines.join('\n')
}

// ─── design.md ────────────────────────────────────────────────────────────────

// Extracto seguro para markdown: elimina comentarios HTML y nunca corta dentro
// de un comentario/fence. Si trunca, cierra un fence abierto y marca el corte
// (CLI-03). Preferimos perder cola antes que generar un documento inválido.
export function safeMarkdownExcerpt(text, max = 4000) {
  const raw = String(text ?? '')
  const withoutComments = raw
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!--[\s\S]*$/g, '')
    .trim()
  if (!withoutComments) return ''
  if (withoutComments.length <= max) return withoutComments
  let cut = withoutComments.slice(0, max)
  const lastNl = cut.lastIndexOf('\n')
  if (lastNl > max * 0.5) cut = cut.slice(0, lastNl)
  const fences = cut.split('\n').filter(line => /^\s*```/.test(line)).length
  if (fences % 2 === 1) cut += '\n```'
  return `${cut.trimEnd()}\n\n… (extracto truncado)\n`
}

function buildDesign({ ticketId, discoveryMd, discoveryJson, architectureText = '', archDiffText = '', sourceTexts = null }) {
  const tasks = asList(discoveryJson?.tasks)
  const files = taskFiles(tasks)
  const funcs = asList(discoveryJson?.functions)
  const lines = [`# Design: ${ticketId}`, ``, `## Componentes (desde discovery)`, ``]

  if (files.length === 0 && funcs.length === 0) {
    lines.push(`- Open question: discovery.json no identifica archivos (tasks[].files) ni funciones. [generated]`, ``)
  } else {
    if (files.length > 0) {
      lines.push(`### Archivos impactados`, ``)
      for (const file of files) lines.push(`- \`${file}\``)
      lines.push(``)
    }
    if (funcs.length > 0) {
      lines.push(`### Funciones impactadas`, ``)
      for (const f of funcs) lines.push(`- ${textOf(f)}`)
      lines.push(``)
    }
  }

  const decisionResolution = resolveApplicableDecisions(discoveryJson?.decisions ?? [], {
    architecture: architectureText,
    sources: sourceTexts,
    ticketId,
    files,
  })
  const discovered = decisionResolution.applicable.map(d => d.id)
  lines.push(`## Contratos y decisiones`, ``)
  lines.push(discovered.length > 0
    ? discovered.map(d => `- Respetar ${d} según su source.`).join('\n')
    : `- Sin decisiones arquitectónicas específicas declaradas en discovery.`)
  lines.push(``)

  if (String(archDiffText ?? '').trim()) {
    lines.push(`## Decisión arquitectónica aprobada`, ``)
    lines.push(safeMarkdownExcerpt(archDiffText, 4000), ``)
  }

  const contracts = asList(discoveryJson?.contracts)
  if (contracts.length > 0) {
    lines.push(`### Contratos declarados`, ``)
    for (const c of contracts) {
      if (!contractHasDetail(c)) {
        lines.push(`- Open question: el contrato ${textOf(c) || '(sin nombre)'} no declara request/response/error. [generated]`)
      } else {
        lines.push(`- ${contractText(c)}`)
      }
    }
    lines.push(``)
  }

  const reuse = asList(discoveryJson?.reuse)
  if (reuse.length > 0) {
    lines.push(`## Reuse plan`, ``)
    for (const entry of reuse) {
      const existing = asList(entry?.existing)
        .map(item => `\`${item.path}#${item.symbol}\``)
        .join(', ')
      lines.push(`- **${entry?.capability ?? 'capacidad'}** — ${entry?.mode ?? 'reference'}`)
      if (existing) lines.push(`  - existing: ${existing}`)
      const callSites = asList(entry?.impacts?.call_sites)
      if (callSites.length > 0) lines.push(`  - change_sites: ${callSites.join(', ')}`)
      const tests = asList(entry?.impacts?.tests)
      if (tests.length > 0) lines.push(`  - tests: ${tests.join(', ')}`)
      if (entry?.refactor) {
        lines.push(`  - refactor: ${asList(entry.refactor.from).join(', ') || '—'} → ${entry.refactor.to ?? '—'}`)
      }
    }
    lines.push(``)
  }

  const edgeStructured = asList(discoveryJson?.edge_cases)
    .map(item => {
      if (typeof item === 'string') return item.trim()
      if (!item || typeof item !== 'object') return ''
      const condition = String(item.condition ?? item.scenario ?? item.name ?? '').trim()
      const expected = String(item.expected ?? item.behavior ?? item.description ?? '').trim()
      if (condition && expected) return `${condition} → ${expected}`
      return condition || expected || textOf(item)
    })
    .filter(Boolean)
  const edgeNarrative = sectionBody(discoveryMd, '.*\\b(?:edge|error|borde)s?\\b.*')
  lines.push(`## Edge cases`, ``)
  if (edgeStructured.length > 0) {
    for (const item of edgeStructured) lines.push(`- ${item}`)
  } else if (edgeNarrative) {
    lines.push(edgeNarrative)
  } else {
    lines.push(`- Sin edge cases documentados.`)
  }
  lines.push(``)
  lines.push(`_Generado por harness spec desde discovery. Sin dato inventado._`, ``)
  return lines.join('\n')
}

// ─── tasks.md ─────────────────────────────────────────────────────────────────

function pathExistsForTask(cwd, file) {
  if (!cwd) return false
  const value = String(file ?? '').trim()
  if (!value) return false
  return existsSync(value) || existsSync(join(cwd, value))
}

const CREATE_VERB_RE = /\b(crear|crea|nuevo|nueva|new|generar|generate|a[ñn]adir|agregar|add)\b/i

function taskOwner(task) {
  if (!task || typeof task !== 'object' || Array.isArray(task)) return 'programador'
  return String(task.owner ?? 'programador').trim().toLowerCase() || 'programador'
}

function buildTasks({ ticketId, discoveryJson, context, cwd = null }) {
  const lines = [`# Tasks: ${ticketId}`, ``, `## Checklist de implementación`, ``]
  const tasks = asList(discoveryJson?.tasks)
  const createdPaths = new Set()
  const inactiveTaskLines = []
  const otherOwnerTaskLines = []
  let n = 0

  if (tasks.length === 0) {
    lines.push(`- [ ] T1: Open question: discovery.json no trae tasks; deriva el plan del ticket. (traza: open question) [generated]`, ``)
  } else {
    for (const task of tasks) {
      let title = textOf(task)
      if (!title) continue
      const owner = taskOwner(task)
      const taskFiles = asList(task?.files).map(String).filter(Boolean)
      const newFiles = cwd
        ? taskFiles.filter(file => !pathExistsForTask(cwd, file) && !createdPaths.has(file))
        : []
      if (newFiles.length > 0 && !CREATE_VERB_RE.test(title)) {
        title = `Crear ${newFiles.join(', ')} — ${title}`
      }
      if (newFiles.length > 0) newFiles.forEach(file => createdPaths.add(file))
      const files = taskFiles.map(f => `\`${f}\``).join(', ')
      const rawRequirements = asList(task?.requirements).map(String)
      const activeRefs = []
      const inactiveRefs = []
      for (const ref of rawRequirements) {
        const mapped = context.behaviorMap.get(ref) ?? ref
        if (INACTIVE_BEHAVIOR_STATUSES.has(String(mapped))) {
          const entry = context.inactiveByOriginal.get(ref)
          inactiveRefs.push(`${entry?.status ?? mapped} ${ref}`)
          continue
        }
        if (mapped === 'open question') {
          activeRefs.push('open question')
          continue
        }
        activeRefs.push(requirementResolves(context.ids, mapped) ? mapped : 'open question')
      }
      if (activeRefs.length === 0 && inactiveRefs.length > 0) {
        inactiveTaskLines.push(
          `- No activa (${inactiveRefs.join(', ')}): ${title}${files ? ` — ${files}` : ''}`
        )
        continue
      }
      const requirements = [...new Set(activeRefs.length > 0 ? activeRefs : ['open question'])].join(', ')
      if (owner !== 'programador') {
        otherOwnerTaskLines.push(
          `- [owner: ${owner}] ${title}${files ? ` — ${files}` : ''} (traza: ${requirements})`
        )
        continue
      }
      const generated = requirements.includes('open question')
      lines.push(`- [ ] T${++n}: ${title}${files ? ` — ${files}` : ''} (traza: ${requirements})${generated ? ' [generated]' : ''}`)
    }
    lines.push(``)
  }

  if (otherOwnerTaskLines.length > 0) {
    lines.push(`## Tareas de otros owners (handoff — no implementar)`, ``)
    for (const line of otherOwnerTaskLines) lines.push(line)
    lines.push(``)
  }
  if (inactiveTaskLines.length > 0) {
    lines.push(`## Tareas no activas (no implementar)`, ``)
    for (const line of inactiveTaskLines) lines.push(line)
    lines.push(``)
  }

  lines.push(
    `Nota QA (post-impl, D6): si se crea una suite bajo \`progress/${ticketId}/playwright/\`, QA es dueño de \`playwright.config.ts\` y debe asegurar \`testMatch\` con \`progress/${ticketId}/playwright/**/*.spec.ts\` o el glob general \`progress/*/playwright/**/*.spec.ts\`.`,
    ``
  )
  lines.push(`Regla: cada task traza a al menos un R{n} de requirements.md.`, ``)
  lines.push(`_Generado por harness spec desde discovery. Sin dato inventado._`, ``)
  return lines.join('\n')
}

// ─── Entrada principal ────────────────────────────────────────────────────────

export function generateSpecs({
  ticketId, summary, descriptionText, discoveryMd, discoveryJson,
  archSignalsApplied = false, architectureText = '', archDiffText = '', sourceTexts = null,
  cwd = null,
}) {
  if (!discoveryMd || !discoveryMd.trim()) {
    throw new Error(`Sin discovery para ${ticketId}: corre el agente discovery primero`)
  }
  const reconciled = reconcileContracts(discoveryJson ?? {}, archDiffText)
  if (reconciled.errors.length > 0) {
    throw new Error(`Contratos de discovery inválidos: ${reconciled.errors.join('; ')}`)
  }
  if (reconciled.pending.length > 0) {
    throw new Error(
      `Contratos pendientes de reconciliación arquitectónica: ` +
      reconciled.pending.map(item => item.id).join(', ') +
      `. Registrá la resolución en arch_diff.md (harness:arch-resolutions) o actualizá discovery.json antes de generar specs.`
    )
  }
  const effectiveDiscoveryJson = { ...(discoveryJson ?? {}), contracts: reconciled.contracts }
  const context = buildRequirementContext({ descriptionText, discoveryJson: effectiveDiscoveryJson, archSignalsApplied })
  return {
    requirements: buildRequirements({
      ticketId,
      summary,
      descriptionText,
      discoveryMd,
      discoveryJson: effectiveDiscoveryJson,
      context,
      architectureText,
      archDiffText,
      sourceTexts,
    }),
    design:       buildDesign({ ticketId, discoveryMd, discoveryJson: effectiveDiscoveryJson, architectureText, archDiffText, sourceTexts }),
    tasks:        buildTasks({ ticketId, discoveryJson: effectiveDiscoveryJson, context, cwd }),
  }
}
