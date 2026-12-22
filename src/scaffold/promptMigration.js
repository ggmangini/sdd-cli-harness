import fsExtra from 'fs-extra'
import { join } from 'path'
import { getAgentRoles } from './agentRoles.js'
import { saveHarnessConfig } from '../config/loader.js'
import { readToolingManifest, contentHash } from '../project/tooling.js'

const { pathExists, readFile, writeFile, ensureDir } = fsExtra

function normalizeNewlines(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n').trim()
}

// Extrae solo las reglas del proyecto. Casos seguros:
//   1) el archivo es exactamente la base -> no hay override;
//   2) empieza con la base -> el resto son reglas;
//   3) la base no aparece -> el archivo es 100% proyecto.
// Si la base aparece en el medio o se repite, es ambiguo: no se migra y se
// conserva el archivo legacy para revisión humana.
export function extractProjectRules(current, base) {
  const text = normalizeNewlines(current)
  const baseText = normalizeNewlines(base)
  if (!text) return { kind: 'empty', rules: '' }
  if (!baseText) return { kind: 'project-only', rules: text }
  if (text === baseText) return { kind: 'base-only', rules: '' }
  if (text.startsWith(baseText)) {
    const rest = text.slice(baseText.length).trim()
    if (rest.includes(baseText)) {
      return { kind: 'ambiguous', rules: '', reason: 'la base se repite después del prefijo' }
    }
    return { kind: 'base-prefix', rules: rest }
  }
  if (text.includes(baseText)) {
    return { kind: 'ambiguous', rules: '', reason: 'la base aparece embebida, no al inicio' }
  }
  // Si el archivo comparte la mayor parte de las líneas sustantivas de la base
  // pero no es idéntico, es una base editada: migrarlo duplicaría la base.
  const baseLines = baseText.split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 20)
  if (baseLines.length >= 3) {
    const textLines = new Set(text.split('\n').map(line => line.trim()))
    const overlap = baseLines.filter(line => textLines.has(line)).length
    if (overlap / baseLines.length >= 0.6) {
      return {
        kind: 'ambiguous',
        rules: '',
        reason: 'el archivo se parece a una base editada; separa las reglas de proyecto',
      }
    }
  }
  return { kind: 'project-only', rules: text }
}

// Detecta prompts personalizados en `.harness/agents/prompts/` aunque el
// config no los haya listado en `prompt_overrides`. Evita que un regenerate
// pise una personalización que el proyecto no declaró.
export async function detectLegacyPromptRoles(cwd, harness) {
  const project = harness?.project ?? {}
  // Un objeto `{ role: source }` ya es versionado: no se re-detecta.
  if (project.prompt_overrides && !Array.isArray(project.prompt_overrides)) return []
  const baseRoles = getAgentRoles({
    contextDocs: project.context_docs,
    contextDocsByRole: project.context_docs_by_role,
    docMaintenance: project.doc_maintenance,
    docContracts: project.doc_contracts,
    promptOverrides: null,
  })
  const manifest = await readToolingManifest(cwd).catch(() => null)
  const detected = []
  for (const [role, baseRole] of Object.entries(baseRoles)) {
    const rel = `.harness/agents/prompts/${role}.md`
    const file = join(cwd, rel)
    if (!await pathExists(file)) continue
    let current = ''
    try { current = await readFile(file, 'utf8') } catch { continue }
    if (!current.trim()) continue
    const known = manifest?.hashes?.[rel]
    if (known && contentHash(current) === known) continue
    const result = extractProjectRules(current, baseRole.prompt)
    if (result.kind === 'base-only' || result.kind === 'empty') continue
    detected.push({ role, kind: result.kind, reason: result.reason ?? null })
  }
  return detected
}

// Normaliza overrides legacy (array de roles) a overrides source versionados.
// No pide al usuario elegir paths: el path canónico es prompts/<role>.md.
export async function migrateLegacyPromptOverrides(cwd, harness, { write = true } = {}) {
  const project = harness?.project ?? {}
  const legacyArray = Array.isArray(project.prompt_overrides)
  const listed = legacyArray
    ? [...new Set(project.prompt_overrides.map(String).filter(Boolean))]
    : []
  const detected = legacyArray || !project.prompt_overrides
    ? await detectLegacyPromptRoles(cwd, harness)
    : []
  const legacyRoles = [...new Set([...listed, ...detected.map(item => item.role)])]
  if (legacyRoles.length === 0) {
    if (legacyArray) {
      const baseResult = {
        migrated: false, config_only: true, files: [], roles: [], ambiguous: [],
        missing: [], skipped: [], blocked: false, detected: [],
      }
      if (!write) return { ...baseResult, config_pending: true }
      const next = { ...harness, project: { ...project, prompt_overrides: {} } }
      await saveHarnessConfig(next, cwd)
      return { ...baseResult, config_migrated: true, config: next }
    }
    return {
      migrated: false, files: [], roles: [], ambiguous: [], missing: [],
      skipped: [], blocked: false, detected: [],
    }
  }

  const manifest = await readToolingManifest(cwd).catch(() => null)

  const baseRoles = getAgentRoles({
    contextDocs: project.context_docs,
    contextDocsByRole: project.context_docs_by_role,
    docMaintenance: project.doc_maintenance,
    docContracts: project.doc_contracts,
    promptOverrides: null,
  })

  const files = []
  const overrides = {}
  const ambiguous = []
  const missing = []
  const skipped = []
  const extracted = []

  for (const role of legacyRoles) {
    if (!baseRoles[role]) {
      missing.push({ role, reason: 'rol desconocido' })
      continue
    }
    const file = join(cwd, '.harness', 'agents', 'prompts', `${role}.md`)
    if (!await pathExists(file)) {
      missing.push({ role, reason: 'prompt legacy ausente' })
      continue
    }
    let current = ''
    try {
      current = await readFile(file, 'utf8')
    } catch {
      ambiguous.push({ role, reason: 'prompt ilegible' })
      continue
    }
    // Si el hash coincide con el manifiesto de tooling, el archivo es una
    // copia generada por una versión anterior del CLI y no fue editado por el
    // proyecto: se regenera, no se migra como regla de proyecto ni bloquea.
    const known = manifest?.hashes?.[`.harness/agents/prompts/${role}.md`]
    if (known && contentHash(current) === known) {
      skipped.push({ role, reason: 'generated-untouched' })
      continue
    }
    const result = extractProjectRules(current, baseRoles[role].prompt)
    if (result.kind === 'ambiguous') {
      ambiguous.push({ role, reason: result.reason })
      continue
    }
    if (!result.rules) {
      skipped.push({ role, reason: result.kind })
      continue
    }
    const rel = `prompts/${role}.md`
    extracted.push({ role, rel, rules: result.rules, kind: result.kind })
    overrides[role] = rel
    files.push(rel)
  }

  // Ante ambigüedad no se escribe nada: conservar el legacy y reportar. Un
  // override a medias sería peor que no migrar.
  if (ambiguous.length > 0) {
    return {
      migrated: false,
      blocked: true,
      files: [],
      roles: [],
      ambiguous,
      missing,
      skipped,
      extracted,
      detected,
    }
  }

  if (!write) {
    return {
      migrated: extracted.length > 0,
      config_only: legacyArray && extracted.length === 0,
      config_pending: legacyArray && extracted.length === 0,
      blocked: false,
      files,
      roles: Object.keys(overrides),
      ambiguous,
      missing,
      skipped,
      extracted,
      detected,
    }
  }

  if (extracted.length === 0) {
    if (legacyArray) {
      const next = { ...harness, project: { ...project, prompt_overrides: {} } }
      await saveHarnessConfig(next, cwd)
      return {
        migrated: false,
        config_migrated: true,
        config_only: true,
        blocked: false,
        files: [],
        roles: [],
        ambiguous,
        missing,
        skipped,
        extracted,
        detected,
        config: next,
      }
    }
    return {
      migrated: false,
      blocked: false,
      files: [],
      roles: [],
      ambiguous,
      missing,
      skipped,
      extracted,
      detected,
    }
  }

  for (const item of extracted) {
    await ensureDir(join(cwd, 'prompts'))
    await writeFile(join(cwd, item.rel), item.rules + '\n', 'utf8')
  }

  const next = {
    ...harness,
    project: {
      ...project,
      prompt_overrides: overrides,
      source_paths: [...new Set([...(project.source_paths ?? []), 'prompts/'])],
    },
  }
  await saveHarnessConfig(next, cwd)
  return {
    migrated: true,
    blocked: false,
    files,
    roles: Object.keys(overrides),
    ambiguous,
    missing,
    skipped,
    extracted,
    detected,
    config: next,
  }
}
