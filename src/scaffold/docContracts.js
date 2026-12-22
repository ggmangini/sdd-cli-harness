import fsExtra from 'fs-extra'
import { join } from 'path'
import { ROLE_NAMES } from '../config/schema.js'
import { getBaseTemplates } from './templates.js'

const { pathExists, readFile } = fsExtra

export const DEFAULT_CONTEXT_DOCS = [
  'docs/conventions.md',
  'docs/specs.md',
  'docs/verification.md',
  'docs/lecciones.md',
  'docs/lessons.md',
]

export const CONTEXT_DESCRIPTIONS = {
  'docs/conventions.md': 'convenciones del proyecto',
  'docs/specs.md': 'guía EARS',
  'docs/verification.md': 'reglas de verificación/trazabilidad',
  'docs/lecciones.md': 'lecciones del proyecto, si existe',
  'docs/lessons.md': 'project lessons, if present',
}

// Contrato de los documentos que el CLI siembra o referencia. El contenido es
// del proyecto; el CLI cuida propósito, versión de template, lectores, trigger
// de actualización y qué información no corresponde a cada documento.
export const DOC_CONTRACTS = {
  'docs/architecture.md': {
    required: true,
    template: null,
    templateVersion: 1,
    purpose: 'Arquitectura del sistema, mapa de código y decisiones DA',
    mustNotContain: [{
      pattern: /^\s*-\s*\[\s*[x ]\]\s*T\d+/m,
      reason: 'las tasks del ticket van en progress/<ticket>/specs/tasks.md',
    }],
    readers: ['leader', 'arquitecto', 'spec_author', 'programador', 'implementer', 'reviewer'],
    maintainer: 'arquitecto',
    updateWhen: 'cambia la arquitectura, el mapa de código o una decisión DA',
  },
  'docs/conventions.md': {
    required: true,
    template: 'docs/conventions.md',
    templateVersion: 1,
    purpose: 'Convenciones de naming, labels y proceso del proyecto',
    mustNotContain: [],
    readers: ['leader', 'discovery', 'arquitecto', 'spec_author', 'qa', 'reviewer', 'programador', 'implementer'],
    maintainer: 'leader',
    updateWhen: 'cambia una convención de naming, labels o proceso',
  },
  'docs/specs.md': {
    required: true,
    template: 'docs/specs.md',
    templateVersion: 2,
    purpose: 'Guía de formato EARS y contrato de specs',
    mustNotContain: [],
    readers: ['spec_author', 'qa', 'reviewer'],
    maintainer: 'spec_author',
    updateWhen: 'cambia el formato EARS o el contrato de specs',
  },
  'docs/verification.md': {
    required: true,
    template: 'docs/verification.md',
    templateVersion: 1,
    purpose: 'Reglas de verificación, evidencia y trazabilidad',
    mustNotContain: [],
    readers: ['qa', 'reviewer', 'leader'],
    maintainer: 'qa',
    updateWhen: 'cambian las reglas de verificación, evidencia o trazabilidad',
  },
  'docs/lecciones.md': {
    required: false,
    template: null,
    templateVersion: null,
    purpose: 'Lecciones reutilizables del proyecto',
    mustNotContain: [],
    readers: [],
    maintainer: null,
    updateWhen: null,
  },
  'docs/lessons.md': {
    required: false,
    template: null,
    templateVersion: null,
    purpose: 'Reusable project lessons',
    mustNotContain: [],
    readers: [],
    maintainer: null,
    updateWhen: null,
  },
}

// Contratos definidos por el proyecto. Solo agregan/ajustan metadata; no
// pueden cambiar required/template/mustNotContain de los docs base.
export function mergeDocContracts(projectContracts = {}, base = DOC_CONTRACTS) {
  const merged = { ...base }
  for (const [doc, contract] of Object.entries(projectContracts ?? {})) {
    if (!contract || typeof contract !== 'object' || Array.isArray(contract)) continue
    const baseContract = base[doc]
    merged[doc] = {
      ...(baseContract ?? {
        required: false,
        template: null,
        templateVersion: null,
        mustNotContain: [],
      }),
      purpose: contract.purpose ?? baseContract?.purpose ?? null,
      readers: Array.isArray(contract.readers) ? contract.readers : (baseContract?.readers ?? []),
      maintainer: contract.maintainer ?? baseContract?.maintainer ?? null,
      updateWhen: contract.updateWhen ?? baseContract?.updateWhen ?? null,
      required: baseContract?.required ?? false,
      template: baseContract?.template ?? null,
      templateVersion: baseContract?.templateVersion ?? null,
      mustNotContain: baseContract?.mustNotContain ?? [],
    }
  }
  return merged
}

export const DOC_ROUTING = `## Document routing

- System architecture, code map, architectural decisions -> \`docs/architecture.md\`
- Naming, labels and process conventions -> \`docs/conventions.md\`
- EARS and spec format rules -> \`docs/specs.md\`
- Verification, evidence and traceability rules -> \`docs/verification.md\`
- Reusable lessons -> \`docs/lecciones.md\`
- Ticket requirements -> \`progress/<ticket>/specs/requirements.md\`
- Ticket design and contracts -> \`progress/<ticket>/specs/design.md\`
- Ticket plan and tasks -> \`progress/<ticket>/specs/tasks.md\`
- Test matrix -> \`progress/<ticket>/qa_matrix.json\`
- Review findings -> \`progress/<ticket>/review.json\`

Do not duplicate information across documents. If information belongs to another document, write it in the canonical document or open a question. Never put ticket tasks or requirements in architecture/conventions, and never put architecture decisions in ticket requirements.`

export function docsForRole(globalDocs = DEFAULT_CONTEXT_DOCS, byRole = {}, role = null, {
  contracts = DOC_CONTRACTS,
  projectDocs = [],
} = {}) {
  // Todos los docs con contrato (base + project docs) cuyo reader/maintainer
  // sea el rol entran en su Input; no depender solo de projectDocs ni de la
  // lista default (B-06). `globalDocs` vacío cae a DEFAULT_CONTEXT_DOCS.
  const fromContracts = Object.entries(contracts ?? {})
    .filter(([doc, contract]) =>
      contract?.readers?.includes(role) ||
      contract?.maintainer === role ||
      (Array.isArray(projectDocs) && projectDocs.includes(doc) && !contract?.maintainer && !(contract?.readers?.length > 0))
    )
    .map(([doc]) => doc)
  const baseDocs = Array.isArray(globalDocs) && globalDocs.length > 0 ? globalDocs : DEFAULT_CONTEXT_DOCS
  return [...new Set([
    ...baseDocs,
    ...((byRole?.[role] ?? [])),
    ...fromContracts,
  ].filter(Boolean))]
}

export function maintenanceForRole(role, { overrides = {}, contracts = DOC_CONTRACTS } = {}) {
  const lines = []
  for (const [path, contract] of Object.entries(contracts)) {
    const override = overrides?.[path] ?? {}
    const maintainer = override.maintainer ?? contract.maintainer
    if (maintainer !== role) continue
    const updateWhen = override.updateWhen ?? contract.updateWhen
    if (!updateWhen) continue
    lines.push(
      `- \`${path}\`: ${updateWhen}. Update it if this ticket changes that contract and declare it in \`doc_impact\` (status \`updated\`) and \`files_modified\`/artifacts; the CLI includes declared docs in commitScope/reviewScope. If the change is out of scope or owned by another role, open a question.`
    )
  }
  if (lines.length === 0) {
    lines.push(
      '- No sos maintainer de docs del proyecto. Si este ticket cambia un doc, no lo reescribas: registrá un `doc_impact` con `status: handoff`, `path`, `owner`, `reason` y `evidence`; si no sabés el owner, abrí una pregunta.'
    )
  } else {
    lines.push(
      '- Si este ticket cambia un doc del proyecto que no es tuyo, no lo reescribas: registrá un `doc_impact` con `status: handoff`, `path`, `owner`, `reason` y `evidence`.'
    )
  }
  return lines
}

function templateVersion(content) {
  const match = String(content ?? '').match(/<!--\s*harness-doc:\s*\S+\s+v(\d+)\s*-->/i)
  return match ? Number(match[1]) : null
}

export async function checkContextDocs(cwd = process.cwd(), {
  globalDocs = DEFAULT_CONTEXT_DOCS,
  byRole = {},
  contracts = DOC_CONTRACTS,
  maintenance = {},
} = {}) {
  const docs = [...new Set([
    ...(globalDocs ?? []),
    ...Object.values(byRole ?? {}).flat(),
  ].filter(Boolean))]
  const warnings = []
  const maintenanceProblems = []
  const templates = getBaseTemplates('')

  if (maintenance !== undefined && maintenance !== null) {
    if (typeof maintenance !== 'object' || Array.isArray(maintenance)) {
      maintenanceProblems.push('project.doc_maintenance debe ser un objeto')
    } else {
      for (const [doc, override] of Object.entries(maintenance)) {
        if (!contracts[doc]) {
          maintenanceProblems.push(`project.doc_maintenance: "${doc}" no tiene contrato en el CLI`)
          continue
        }
        if (override !== undefined && (typeof override !== 'object' || Array.isArray(override))) {
          maintenanceProblems.push(`project.doc_maintenance: "${doc}" debe ser un objeto`)
          continue
        }
        if (override?.maintainer !== undefined && !String(override.maintainer ?? '').trim()) {
          maintenanceProblems.push(`project.doc_maintenance: "${doc}" tiene maintainer vacío`)
        }
        if (override?.updateWhen !== undefined && !String(override.updateWhen ?? '').trim()) {
          maintenanceProblems.push(`project.doc_maintenance: "${doc}" tiene updateWhen vacío`)
        }
      }
    }
  }

  for (const doc of docs) {
    const contract = contracts[doc]
    if (!contract) {
      warnings.push(`${doc}: no tiene contrato en DOC_CONTRACTS; el CLI no lo mantiene`)
      continue
    }
    const file = join(cwd, doc)
    if (!await pathExists(file)) {
      if (contract.required) {
        warnings.push(`${doc}: falta un context doc requerido`)
      }
      continue
    }
    const content = await readFile(file, 'utf8').catch(() => '')
    if (contract.template && contract.templateVersion) {
      const current = templateVersion(content)
      if (current !== null && current < contract.templateVersion) {
        warnings.push(
          `${doc}: template v${current}; el CLI espera v${contract.templateVersion}. Revisalo contra el template actual.`
        )
      } else if (current === null && templates[contract.template]) {
        const seed = String(templates[contract.template])
          .replace(/<!--\s*harness-doc:[^>]*-->\s*/i, '')
          .trim()
        const seedTitle = seed.split('\n')[0]?.trim() ?? ''
        if (content.trim() === seed) {
          warnings.push(`${doc}: sigue siendo el seed del CLI; revisá si el proyecto necesita personalizarlo.`)
        } else if (seedTitle && content.trim().startsWith(seedTitle)) {
          warnings.push(
            `${doc}: sin marker de versión; revisalo contra el template actual y agregá el marker si corresponde.`
          )
        }
      }
    }
    for (const rule of contract.mustNotContain ?? []) {
      if (rule.pattern.test(content)) warnings.push(`${doc}: ${rule.reason}`)
    }
  }

  return { docs, warnings, maintenanceProblems }
}

// ─── Validación de ownership y doc_impact ───────────────────────────────────

function normalizeDocPath(path) {
  return String(path ?? '').replace(/\\/g, '/').replace(/^\.\//, '').trim()
}

export function effectiveMaintainer(path, {
  contracts = DOC_CONTRACTS,
  maintenance = {},
} = {}) {
  const rel = normalizeDocPath(path)
  const override = maintenance?.[rel] ?? maintenance?.[path]
  const contract = contracts?.[rel] ?? contracts?.[path]
  return String(override?.maintainer ?? contract?.maintainer ?? '').trim() || null
}

// Avisos B-15: si el proyecto declara un doc de lecciones (por path/purpose)
// debe tener maintainer y updateWhen efectivos. Se usa en `doctor`.
export function lessonsContractWarnings(projectContracts = {}, maintenance = {}) {
  const warnings = []
  const re = /lecci[oó]n|lessons?/i
  for (const [path, contract] of Object.entries(projectContracts ?? {})) {
    if (!contract || typeof contract !== 'object' || Array.isArray(contract)) continue
    const override = maintenance?.[path] ?? {}
    const hay = `${path} ${contract.purpose ?? ''} ${override.updateWhen ?? contract.updateWhen ?? ''}`
    if (!re.test(hay)) continue
    const maintainer = String(override.maintainer ?? contract.maintainer ?? '').trim()
    const updateWhen = String(override.updateWhen ?? contract.updateWhen ?? '').trim()
    if (!maintainer) warnings.push(`doc_contracts "${path}": doc de lecciones sin maintainer`)
    if (!updateWhen) warnings.push(`doc_contracts "${path}": doc de lecciones sin updateWhen`)
  }
  return warnings
}

export function validateDocContracts({
  contracts = DOC_CONTRACTS,
  maintenance = {},
  knownRoles = ROLE_NAMES,
} = {}) {
  const errors = []
  const warnings = []
  const known = new Set(knownRoles)

  for (const [path, contract] of Object.entries(contracts ?? {})) {
    if (!contract || typeof contract !== 'object') continue
    const maintainer = String(contract.maintainer ?? '').trim()
    const readers = Array.isArray(contract.readers) ? contract.readers.map(String) : []
    if (maintainer && !known.has(maintainer)) {
      errors.push(`doc_contracts: "${path}" tiene maintainer desconocido (${maintainer}).`)
    }
    for (const reader of readers) {
      if (!known.has(reader)) {
        errors.push(`doc_contracts: "${path}" tiene reader desconocido (${reader}).`)
      }
    }
    if (readers.length === 0) {
      warnings.push(`doc_contracts: "${path}" no declara readers.`)
    }
    if (maintainer && readers.length > 0 && !readers.includes(maintainer)) {
      warnings.push(`doc_contracts: "${path}" tiene maintainer que no está en readers.`)
    }
    if (contract.updateWhen !== undefined && !String(contract.updateWhen).trim()) {
      warnings.push(`doc_contracts: "${path}" tiene updateWhen vacío.`)
    }
  }

  for (const [path, override] of Object.entries(maintenance ?? {})) {
    if (!contracts?.[path] && !contracts?.[normalizeDocPath(path)]) {
      errors.push(`project.doc_maintenance: "${path}" no tiene contrato en el CLI.`)
      continue
    }
    if (override !== undefined && (typeof override !== 'object' || Array.isArray(override))) {
      errors.push(`project.doc_maintenance: "${path}" debe ser un objeto.`)
      continue
    }
    const maintainer = String(override?.maintainer ?? '').trim()
    if (maintainer && !known.has(maintainer)) {
      errors.push(`project.doc_maintenance: "${path}" tiene maintainer desconocido (${maintainer}).`)
    }
    if (override?.updateWhen !== undefined && !String(override.updateWhen).trim()) {
      errors.push(`project.doc_maintenance: "${path}" tiene updateWhen vacío.`)
    }
  }

  return { errors, warnings }
}

export function validateDocImpact(docImpact, {
  role = null,
  knownRoles = ROLE_NAMES,
  contracts = DOC_CONTRACTS,
  maintenance = {},
} = {}) {
  const errors = []
  const warnings = []
  if (docImpact === undefined || docImpact === null) return { errors, warnings }
  if (typeof docImpact !== 'object' || Array.isArray(docImpact)) {
    errors.push('doc_impact debe ser un objeto.')
    return { errors, warnings }
  }

  const status = String(docImpact.status ?? 'none')
  const docs = Array.isArray(docImpact.docs) ? docImpact.docs : []
  if (!['none', 'updated', 'handoff', 'open'].includes(status)) {
    errors.push(`doc_impact: status inválido (${status}).`)
    return { errors, warnings }
  }
  if (status === 'none' && docs.length > 0) {
    errors.push('doc_impact: status=none no admite docs.')
  }
  if (status !== 'none' && docs.length === 0) {
    errors.push(`doc_impact: status=${status} requiere al menos un doc.`)
  }

  const known = new Set(knownRoles)
  for (const [index, entry] of docs.entries()) {
    const path = normalizeDocPath(entry?.path)
    const owner = String(entry?.owner ?? '').trim()
    const reason = String(entry?.reason ?? '').trim()
    const label = path || `docs[${index}]`
    if (!path) errors.push(`doc_impact.${label}: falta path.`)
    if (owner && !known.has(owner)) {
      errors.push(`doc_impact.${label}: owner desconocido (${owner}).`)
    }
    if (status === 'handoff') {
      if (!owner) errors.push(`doc_impact.${label}: handoff requiere owner.`)
      const expected = path ? effectiveMaintainer(path, { contracts, maintenance }) : null
      if (owner && expected && owner !== expected) {
        errors.push(`doc_impact.${label}: handoff a ${owner}, pero el maintainer es ${expected}.`)
      }
      if (owner && !expected) {
        warnings.push(`doc_impact.${label}: no hay contrato/maintainer para validar el owner.`)
      }
    }
    if (status === 'open' && !reason) {
      errors.push(`doc_impact.${label}: open requiere reason.`)
    }
    if (status === 'updated' && role && owner && owner !== role) {
      warnings.push(`doc_impact.${label}: updated por ${role}, owner declarado ${owner}.`)
    }
  }

  return { errors, warnings }
}
