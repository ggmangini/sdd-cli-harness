import fsExtra from 'fs-extra'
import { isAbsolute, resolve } from 'path'

const { readFile } = fsExtra

// Paths generados/locales que nunca pueden ser fuente de un override: si el
// proyecto edita ahí, el cambio no se commitea y se pierde en el próximo
// checkout.
const FORBIDDEN_PREFIXES = ['.harness/', '.claude/', '.opencode/', 'progress/']

function normalizeRelPath(path) {
  return String(path ?? '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .trim()
}

export function normalizePromptOverrides(raw) {
  if (Array.isArray(raw)) {
    return {
      legacyRoles: [...new Set(raw.map(String).map(s => s.trim()).filter(Boolean))],
      entries: [],
    }
  }
  if (raw && typeof raw === 'object') {
    return {
      legacyRoles: [],
      entries: Object.entries(raw)
        .map(([role, path]) => ({ role: String(role).trim(), path: normalizeRelPath(path) }))
        .filter(entry => entry.role && entry.path),
    }
  }
  return { legacyRoles: [], entries: [] }
}

// Lee los overrides versionados desde paths source. Un path bajo .harness/,
// .claude/, .opencode/ o progress/ es un error: no se commitea.
export async function loadPromptOverrides(cwd = process.cwd(), raw = null) {
  const normalized = normalizePromptOverrides(raw)
  const byRole = new Map()
  for (const entry of normalized.entries) {
    if (isAbsolute(entry.path)) {
      throw new Error(`prompt_overrides: "${entry.role}" debe ser un path relativo al repo, no absoluto`)
    }
    if (entry.path.startsWith('..') || FORBIDDEN_PREFIXES.some(prefix => entry.path.startsWith(prefix))) {
      throw new Error(
        `prompt_overrides: "${entry.role}" apunta a un path generado/local (${entry.path}). ` +
        'Mueve el override a un path source y commitealo.'
      )
    }
    const file = resolve(cwd, entry.path)
    let content
    try {
      content = await readFile(file, 'utf8')
    } catch (err) {
      throw new Error(`prompt_overrides: no se pudo leer ${entry.path} para "${entry.role}": ${err.message}`)
    }
    if (!content.trim()) {
      throw new Error(`prompt_overrides: ${entry.path} para "${entry.role}" está vacío`)
    }
    byRole.set(entry.role, { content, path: entry.path })
  }
  return { ...normalized, byRole }
}

// Composición aditiva: el prompt base conserva sus invariantes y el proyecto
// agrega reglas. No hay reemplazo total: borrar el contrato del rol no es un
// override válido.
export function applyPromptOverrides(roles, overrides) {
  if (!overrides?.byRole?.size) return roles
  for (const [role, entry] of overrides.byRole) {
    if (!roles[role]) {
      throw new Error(`prompt_overrides: rol desconocido "${role}"`)
    }
    roles[role].prompt = `${roles[role].prompt}\n\n## Project rules (source: ${entry.path})\n\n${entry.content.trim()}\n`
  }
  return roles
}
