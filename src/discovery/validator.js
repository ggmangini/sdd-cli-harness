import fsExtra from 'fs-extra'
const { pathExists, readFile } = fsExtra
import { join } from 'path'
import { DISCOVERY_DEPTH } from './runner.js'
import { detectTaskType } from '../jira/labels.js'
import { isMeasurableStatement } from '../specs/measurable.js'
import { validateReuseAssessment } from '../qa/reuseContract.js'
import { validateHealthcheckSpec } from '../qa/probeSpec.js'
import { ROLE_NAMES } from '../config/schema.js'
import { loadProjectBoundary, workPathBoundaryIssue } from '../project/scope.js'

// ─── Required sections by type ────────────────────────────────────────────────

function getRequiredSections(ticket, hasChildren) {
  const typeName = ticket.fields?.issuetype?.name?.toLowerCase() ?? ''
  const labels = ticket.fields?.labels ?? []
  const taskType = detectTaskType(labels)

  if (typeName.includes('epic')) {
    const depth = hasChildren ? DISCOVERY_DEPTH.epic.withChildren : DISCOVERY_DEPTH.epic.noChildren
    return depth.outputs
  }
  if (typeName.includes('story')) return DISCOVERY_DEPTH.story.sections
  if (typeName.includes('bug'))   return DISCOVERY_DEPTH.bug.sections

  const taskDepth = DISCOVERY_DEPTH.task[taskType] ?? DISCOVERY_DEPTH.task.dev
  return taskDepth.sections
}

// Claves que consume el generador determinístico de specs. Deben estar
// presentes aunque el ticket no tenga ese aspecto (array vacío es válido):
// así se distingue "no aplica" de "el agente lo olvidó".
export const REQUIRED_DISCOVERY_MACHINE_KEYS = ['fields', 'functions', 'contracts', 'behavior', 'tasks']

// Pistas agnósticas de que el ticket necesita declarar `environment`
// (servicios, credenciales, permisos, recursos). No se exige para tickets
// puramente documentales/locales sin integración.
const ENV_NEED_RE = /\b(api|http|https|endpoint|database|db|sql|postgres|mysql|sqlite|service|server|container|docker|credential|credentials|token|auth|login|session|queue|redis|kafka|smtp|webhook|integration|external|secret|password|bucket|storage|redis|sms|mail)\b|servicio|credencial|token|sesi[oó]n|base de datos|api|integracion|integraci[oó]n/i

export function discoveryNeedsEnvironment(json = {}, ticket = {}) {
  if (Array.isArray(json?.new_integrations_detected) && json.new_integrations_detected.length > 0) return true
  if (Array.isArray(json?.environment?.services) && json.environment.services.length > 0) return true
  const probe = [
    ticket?.fields?.summary,
    ticket?.fields?.description,
    ...(Array.isArray(ticket?.fields?.labels) ? ticket.fields.labels : []),
    ...(Array.isArray(json?.fields) ? json.fields.map(item => typeof item === 'string' ? item : JSON.stringify(item)) : []),
    ...(Array.isArray(json?.functions) ? json.functions.map(item => typeof item === 'string' ? item : JSON.stringify(item)) : []),
    ...(Array.isArray(json?.contracts) ? json.contracts.map(item => typeof item === 'string' ? item : JSON.stringify(item)) : []),
    ...(Array.isArray(json?.tasks) ? json.tasks.map(item => typeof item === 'string' ? item : JSON.stringify(item)) : []),
  ].filter(Boolean).join('\n')
  return ENV_NEED_RE.test(probe)
}

export function environmentErrors(json = {}) {
  const errors = []
  const env = json?.environment
  if (json?.environment === undefined) {
    return ['Discovery JSON missing required field: environment (obligatorio si el ticket usa servicios/credenciales/permisos/recursos; si no aplica, declarar environment: { not_applicable: true, reason } )']
  }
  if (!env || typeof env !== 'object' || Array.isArray(env)) {
    return ['Discovery JSON field environment must be an object']
  }
  if (env.not_applicable === true) {
    if (!String(env.reason ?? '').trim()) errors.push('Discovery JSON environment.not_applicable requiere reason')
    return errors
  }
  for (const key of ['services', 'credentials', 'permissions', 'fixtures', 'resources']) {
    if (env[key] !== undefined && !Array.isArray(env[key])) {
      errors.push(`Discovery JSON environment.${key} must be an array`)
    }
  }
  const hasAny = ['services', 'credentials', 'permissions', 'fixtures', 'resources']
    .some(key => Array.isArray(env[key]) && env[key].length > 0)
  if (!hasAny && !env.not_applicable) {
    errors.push('Discovery JSON environment está vacío: declarar servicios/credenciales/permisos/fixtures/recursos o environment.not_applicable=true con reason')
  }
  for (const [index, cred] of (env.credentials ?? []).entries()) {
    if (!cred || typeof cred !== 'object') continue
    const name = String(cred.name ?? '').trim()
    if (!name) errors.push(`Discovery JSON environment.credentials[${index}] requiere name`)
    if (/^(sk-|ghp_|Bearer\s+)/i.test(name)) {
      errors.push(`Discovery JSON environment.credentials[${index}].name parece un valor secreto; usar nombre de variable`)
    }
    if (cred.required !== undefined && typeof cred.required !== 'boolean') {
      errors.push(`Discovery JSON environment.credentials[${index}].required debe ser booleano`)
    }
    if (cred.how_provided !== undefined && !String(cred.how_provided ?? '').trim()) {
      errors.push(`Discovery JSON environment.credentials[${index}].how_provided debe ser una categoría no vacía`)
    }
    if (cred.probe !== undefined && cred.probe !== null && cred.probe !== '') {
      const probe = String(cred.probe ?? '').trim()
      if (!probe || /[\r\n]/.test(probe)) {
        errors.push(`Discovery JSON environment.credentials[${index}].probe debe ser un comando de una sola línea`)
      }
    }
  }
  for (const [index, service] of (env.services ?? []).entries()) {
    if (!service || typeof service !== 'object') continue
    if (!String(service.name ?? '').trim()) {
      errors.push(`Discovery JSON environment.services[${index}] requiere name`)
    }
    if (service.healthcheck !== undefined) {
      const check = validateHealthcheckSpec(service.healthcheck)
      for (const err of check.errors) {
        errors.push(`Discovery JSON environment.services[${index}].healthcheck: ${err}`)
      }
    }
  }
  return errors
}

// ─── Validate discovery output ────────────────────────────────────────────────

export async function validateDiscovery(ticketId, ticket, hasChildren, cwd = process.cwd()) {
  const mdPath  = join(cwd, 'progress', ticketId, 'discovery.md')
  const jsonPath = join(cwd, 'progress', ticketId, 'discovery.json')

  const errors = []

  // Check markdown exists
  if (!await pathExists(mdPath)) {
    errors.push(`Discovery output not found: progress/${ticketId}/discovery.md`)
    return { valid: false, errors }
  }

  // Check JSON summary
  if (!await pathExists(jsonPath)) {
    errors.push(`Discovery JSON summary not found: progress/${ticketId}/discovery.json`)
  } else {
    try {
      const json = JSON.parse(await readFile(jsonPath, 'utf8'))
      if (json.feature !== ticketId) {
        errors.push(`Discovery JSON feature mismatch: expected ${ticketId}, got ${json.feature}`)
      }
      if (typeof json.arch_impact !== 'boolean') {
        errors.push('Discovery JSON missing required field: arch_impact (boolean)')
      }
      if (!Array.isArray(json.arch_signals)) {
        errors.push('Discovery JSON missing required field: arch_signals (array)')
      }
      if (json.tickets_to_create !== undefined && !Array.isArray(json.tickets_to_create)) {
        errors.push('Discovery JSON field tickets_to_create must be an array')
      }
      for (const key of REQUIRED_DISCOVERY_MACHINE_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(json, key)) {
          errors.push(`Discovery JSON missing required field: ${key} (array; vacío si no aplica)`)
        } else if (!Array.isArray(json[key])) {
          errors.push(`Discovery JSON field ${key} must be an array`)
        }
      }
      if (Array.isArray(json.contracts)) {
        const seenContractIds = new Set()
        json.contracts.forEach((contract, index) => {
          if (!contract || typeof contract !== 'object' || Array.isArray(contract)) return
          const id = String(contract.id ?? '').trim()
          if (id) {
            if (seenContractIds.has(id)) errors.push(`Discovery JSON contracts id duplicado: ${id}`)
            seenContractIds.add(id)
          }
          if (contract.status !== undefined) {
            const status = String(contract.status ?? '').trim().toLowerCase()
            if (!['final', 'pending', 'pending_architecture'].includes(status)) {
              errors.push(`Discovery JSON contracts[${index}].status inválido: ${contract.status}`)
            }
            if ((status === 'pending' || status === 'pending_architecture') && !id) {
              errors.push(`Discovery JSON contracts[${index}] pending requiere "id" para reconciliarse`)
            }
            if (contract.pending_owner !== undefined && !String(contract.pending_owner ?? '').trim()) {
              errors.push(`Discovery JSON contracts[${index}].pending_owner debe ser un rol no vacío`)
            }
          }
        })
      }
      if (json.edge_cases !== undefined && !Array.isArray(json.edge_cases)) {
        errors.push('Discovery JSON field edge_cases must be an array')
      }
      // behavior[] estructurado: el ID es la traza estable que el generador
      // convierte en R3.{n}. Los strings se aceptan por compatibilidad, pero
      // un objeto debe traer id + statement/description.
      if (Array.isArray(json.behavior)) {
        const seen = new Set()
        const behaviorStatuses = new Set(['active', 'deferred', 'conditional', 'out_of_scope'])
        json.behavior.forEach((item, index) => {
          if (typeof item === 'string') return
          if (!item || typeof item !== 'object') {
            errors.push(`Discovery JSON behavior[${index}] debe ser string u objeto`)
            return
          }
          const id = String(item.id ?? '').trim()
          const statement = String(item.statement ?? item.description ?? '').trim()
          const rawStatus = String(item.status ?? 'active').trim().toLowerCase()
          const status = behaviorStatuses.has(rawStatus) ? rawStatus : null
          if (!id) errors.push(`Discovery JSON behavior[${index}] no declara "id"`)
          else if (seen.has(id)) errors.push(`Discovery JSON behavior id duplicado: ${id}`)
          else seen.add(id)
          if (!statement) errors.push(`Discovery JSON behavior[${index}] (${id || 'sin id'}) no declara "statement"`)
          if (!status) {
            errors.push(
              `Discovery JSON behavior[${index}] (${id || 'sin id'}) tiene status inválido ` +
              `"${rawStatus}". Válidos: active | deferred | conditional | out_of_scope.`
            )
          }
          if (status && status !== 'active') {
            if (!String(item.reason ?? '').trim()) {
              errors.push(
                `Discovery JSON behavior[${index}] (${id || 'sin id'}) con status=${status} debe declarar "reason".`
              )
            }
            if (status === 'conditional' && !String(item.applies_when ?? '').trim()) {
              errors.push(
                `Discovery JSON behavior[${index}] (${id || 'sin id'}) con status=conditional debe declarar "applies_when".`
              )
            }
          }
          if (statement && (!status || status === 'active') && isMeasurableStatement(statement)) {
            const source = String(item.source ?? '').trim()
            const measuredAt = String(item.measured_at ?? '').trim()
            if (!source || !measuredAt) {
              errors.push(
                `Discovery JSON behavior[${index}] (${id || 'sin id'}) es medible pero no declara ` +
                `"source" y "measured_at" (o reformúlalo sin métrica).`
              )
            } else if (!/^\d{4}-\d{2}-\d{2}/.test(measuredAt)) {
              errors.push(`Discovery JSON behavior[${index}] measured_at debe ser YYYY-MM-DD`)
            }
          }
        })
      }
      // tasks[].owner + paths: el owner por defecto es programador; las tareas
      // de otro rol existen pero no se mezclan con la checklist de implementación.
      // Un path de otro ticket o fuera de la frontera se rechaza en discovery.
      if (Array.isArray(json.tasks)) {
        const boundary = await loadProjectBoundary(cwd)
        const allowedOwners = new Set([...ROLE_NAMES, 'human'])
        json.tasks.forEach((task, index) => {
          if (typeof task === 'string') return
          if (!task || typeof task !== 'object' || Array.isArray(task)) {
            errors.push(`Discovery JSON tasks[${index}] debe ser string u objeto`)
            return
          }
          const owner = String(task.owner ?? 'programador').trim().toLowerCase()
          if (!allowedOwners.has(owner)) {
            errors.push(
              `Discovery JSON tasks[${index}] owner inválido "${task.owner}". ` +
              `Válidos: ${[...allowedOwners].join(' | ')}.`
            )
          }
          if (task.files === undefined) return
          if (!Array.isArray(task.files)) {
            errors.push(`Discovery JSON tasks[${index}].files debe ser un array de paths`)
            return
          }
          task.files.forEach((file, fileIndex) => {
            const path = String(file ?? '').trim()
            if (!path) return
            const issue = workPathBoundaryIssue(path, { ticketId, boundary })
            if (issue) {
              errors.push(
                `Discovery JSON tasks[${index}].files[${fileIndex}] "${path}" fuera de la frontera del ticket: ${issue}.`
              )
            }
          })
        })
      }
      errors.push(...validateReuseAssessment(json))
      if (discoveryNeedsEnvironment(json, ticket) || json.environment !== undefined) {
        errors.push(...environmentErrors(json))
      }
    } catch {
      errors.push('Discovery JSON is malformed')
    }
  }

  // Check required sections in markdown
  const mdContent = await readFile(mdPath, 'utf8')
  const requiredSections = getRequiredSections(ticket, hasChildren)

  for (const section of requiredSections) {
    const sectionTitle = section.replace(/_/g, ' ')
    const hasSection = new RegExp(sectionTitle, 'i').test(mdContent)
    if (!hasSection) {
      errors.push(`Discovery missing section: "${sectionTitle}"`)
    }
  }

  return { valid: errors.length === 0, errors }
}

// ─── Read discovery JSON summary ──────────────────────────────────────────────

export async function readDiscoverySummary(ticketId, cwd = process.cwd()) {
  const jsonPath = join(cwd, 'progress', ticketId, 'discovery.json')
  if (!await pathExists(jsonPath)) return null
  return JSON.parse(await readFile(jsonPath, 'utf8'))
}
