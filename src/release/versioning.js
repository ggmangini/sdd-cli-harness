import { readFile, writeFile } from 'fs/promises'
import { join } from 'path'

// ─── Fuente de versión del proyecto ──────────────────────────────────────────
// El CLI necesita una versión para el tag de cierre. El default histórico era
// `package.json`; este adaptador permite declarar otra fuente sin ejecutar
// comandos arbitrarios:
//
//   "project": {
//     "versioning": { "provider": "file", "file": "VERSION" }
//   }
//
//   "project": {
//     "versioning": {
//       "provider": "file",
//       "file": "pyproject.toml",
//       "pattern": "version\\s*=\\s*\"(\\d+\\.\\d+\\.\\d+)\""
//     }
//   }
//
// Mitigaciones: solo providers declarativos (`package.json`/`file`), se valida
// semver, se exige que el archivo exista y que la versión cambie. No hay
// `bump_command`/`read_command`: un comando arbitrario desde config es una
// superficie de ejecución que no vale el riesgo para el tagging.

const SEMVER_RE = /(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?/

export function parseVersion(text) {
  const m = String(text ?? '').match(SEMVER_RE)
  if (!m) return null
  return { raw: m[0], major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) }
}

export function extractVersion(text) {
  return parseVersion(text)?.raw ?? null
}

export function nextPatch(version) {
  return nextVersion(version, 'patch')
}

export function nextVersion(version, bump = 'patch') {
  const parsed = parseVersion(version)
  if (!parsed) throw new Error(`versión inválida: ${version}`)
  const kind = String(bump ?? 'patch').toLowerCase()
  if (kind === 'major') return `${parsed.major + 1}.0.0`
  if (kind === 'minor') return `${parsed.major}.${parsed.minor + 1}.0`
  return `${parsed.major}.${parsed.minor}.${parsed.patch + 1}`
}

export function compareVersions(a, b) {
  const left = parseVersion(a)
  const right = parseVersion(b)
  if (!left || !right) return 0
  return left.major - right.major || left.minor - right.minor || left.patch - right.patch
}

// La decisión nace en discovery; review puede corregirla. Puro y testeable.
export function resolveTicketRelease({ discovery = null, review = null } = {}) {
  const source = review?.release ? 'review' : discovery?.release ? 'discovery' : 'none'
  const decision = review?.release ?? discovery?.release ?? null
  const bump = decision?.bump ?? 'none'
  const reason = decision?.reason ?? ''
  if (!['none', 'patch', 'minor', 'major'].includes(bump)) {
    throw new Error(
      `decisión de release inválida en ${source}: "${bump}". ` +
      'Valores permitidos: none, patch, minor, major.'
    )
  }
  return { bump, source, reason }
}

// Decisión pura de cierre. Evita el doble bump cuando la versión ya se
// incrementó manualmente en el árbol pero su tag todavía no existe.
export function planBump(currentVersion, taggedVersions = [], {
  bump = 'patch',
  forceBump = false,
} = {}) {
  const current = extractVersion(currentVersion)
  if (!current) return { action: 'invalid', version: currentVersion }
  const tagged = [...new Set((taggedVersions ?? []).map(extractVersion).filter(Boolean))]
  const latest = tagged.sort(compareVersions).at(-1) ?? null
  if (latest && compareVersions(current, latest) < 0) {
    // Una versión que retrocede no puede producir un tag de release por debajo
    // del último publicado. El CLI normaliza por encima del último tag.
    return { action: 'normalize-up', current, latest, version: nextVersion(latest, bump) }
  }
  if (tagged.includes(current)) {
    // Una decisión de release puede pedir una versión nueva aunque la versión
    // actual ya esté taggeada.
    if (forceBump) return { action: 'bump', from: current, to: nextVersion(current, bump) }
    return { action: 'already-tagged', version: current }
  }
  if (latest && compareVersions(current, latest) > 0) {
    return { action: 'tag-current', version: current }
  }
  return { action: 'bump', from: current, to: nextVersion(current, bump) }
}

function normalizeProvider(versioning) {
  const explicit = String(versioning?.provider ?? '').trim().toLowerCase()
  // Si declara `file` sin provider, se infiere file; default package.json.
  const provider = explicit || (versioning?.file ? 'file' : 'package.json')
  if (!['package.json', 'file'].includes(provider)) {
    throw new Error(
      `project.versioning.provider inválido: "${provider}" ` +
      '(soportados: "package.json", "file")'
    )
  }
  return provider
}

function compilePattern(versioning) {
  const raw = String(versioning?.pattern ?? '').trim()
  if (!raw) return null
  try {
    return new RegExp(raw)
  } catch (err) {
    throw new Error(`project.versioning.pattern inválido: ${err.message}`)
  }
}

function matchVersion(raw, pattern) {
  if (pattern) {
    const m = raw.match(pattern)
    if (!m) return null
    const captured = m[1] && parseVersion(m[1]) ? m[1] : null
    const version = captured ?? extractVersion(m[0])
    if (!version) return null
    return { version, match: m, captured }
  }
  const m = raw.match(SEMVER_RE)
  if (!m) return null
  return { version: m[0], match: m, captured: null }
}

// Devuelve { available, provider, version, files, ... } sin escribir nada.
export async function readVersion({ cwd = process.cwd(), versioning = null } = {}) {
  const provider = normalizeProvider(versioning)

  if (provider === 'package.json') {
    const rel = 'package.json'
    let raw
    try {
      raw = await readFile(join(cwd, rel), 'utf8')
    } catch {
      return { available: false, provider, reason: 'no-package-json', file: rel }
    }
    let pkg
    try {
      pkg = JSON.parse(raw.replace(/^\uFEFF/, ''))
    } catch (err) {
      throw new Error(`package.json inválido: ${err.message}`)
    }
    const version = extractVersion(pkg?.version)
    if (!version) return { available: false, provider, reason: 'invalid-version', file: rel }
    return { available: true, provider, version, files: [rel], file: rel }
  }

  const rel = String(versioning?.file ?? '').trim()
  if (!rel) {
    throw new Error('project.versioning.file es obligatorio con provider="file"')
  }
  let raw
  try {
    raw = await readFile(join(cwd, rel), 'utf8')
  } catch {
    return { available: false, provider, reason: 'no-version-file', file: rel }
  }
  const pattern = compilePattern(versioning)
  const hit = matchVersion(raw, pattern)
  if (!hit) return { available: false, provider, reason: 'invalid-version', file: rel }
  return {
    available: true,
    provider,
    version: hit.version,
    files: [rel],
    file: rel,
    raw,
    pattern,
  }
}

// Aplica una versión exacta (`set`/`pin`) al archivo declarado. No inventa ni
// normaliza el valor: exige semver y conserva el texto alrededor.
export async function setVersion({
  cwd = process.cwd(),
  versioning = null,
  current = null,
  value = null,
} = {}) {
  const next = String(value ?? '').trim()
  if (!parseVersion(next)) throw new Error(`versión inválida: ${value}`)
  const provider = normalizeProvider(versioning)
  const currentVersion = current ?? await readVersion({ cwd, versioning })
  if (!currentVersion.available) {
    return { available: false, provider, reason: currentVersion.reason }
  }
  if (currentVersion.version === next) {
    return {
      available: true, provider, version: next,
      previous: currentVersion.version, files: currentVersion.files, changed: false,
    }
  }
  if (provider === 'package.json') {
    const rel = 'package.json'
    const pkg = JSON.parse((await readFile(join(cwd, rel), 'utf8')).replace(/^\uFEFF/, ''))
    pkg.version = next
    await writeFile(join(cwd, rel), JSON.stringify(pkg, null, 2) + '\n', 'utf8')
    return {
      available: true, provider, version: next,
      previous: currentVersion.version, files: [rel], changed: true,
    }
  }
  const rel = currentVersion.file
  const raw = currentVersion.raw ?? await readFile(join(cwd, rel), 'utf8')
  const pattern = currentVersion.pattern ?? compilePattern(versioning)
  const hit = matchVersion(raw, pattern)
  if (!hit) throw new Error(`no se encontró la versión en ${rel}`)
  const versionInMatch = hit.captured ?? extractVersion(hit.match[0])
  const replacedMatch = versionInMatch
    ? hit.match[0].replace(versionInMatch, next)
    : next
  const replaced = raw.slice(0, hit.match.index) + replacedMatch + raw.slice(hit.match.index + hit.match[0].length)
  await writeFile(join(cwd, rel), replaced, 'utf8')
  return {
    available: true, provider, version: next,
    previous: currentVersion.version, files: [rel], changed: true,
  }
}

// Aplica el bump patch y devuelve la versión nueva. Solo escribe el archivo
// declarado; el llamador decide qué commitear.
export async function bumpVersion({
  cwd = process.cwd(),
  versioning = null,
  current = null,
  bump = 'patch',
} = {}) {
  const provider = normalizeProvider(versioning)
  const currentVersion = current ?? await readVersion({ cwd, versioning })
  if (!currentVersion.available) {
    return { available: false, provider, reason: currentVersion.reason }
  }
  const next = nextVersion(currentVersion.version, bump)

  if (provider === 'package.json') {
    const rel = 'package.json'
    const pkg = JSON.parse((await readFile(join(cwd, rel), 'utf8')).replace(/^\uFEFF/, ''))
    if (pkg.version === next) {
      return { available: true, provider, version: next, previous: currentVersion.version, files: [rel], changed: false }
    }
    pkg.version = next
    await writeFile(join(cwd, rel), JSON.stringify(pkg, null, 2) + '\n', 'utf8')
    return { available: true, provider, version: next, previous: currentVersion.version, files: [rel], changed: true }
  }

  const rel = currentVersion.file
  const raw = currentVersion.raw ?? await readFile(join(cwd, rel), 'utf8')
  const pattern = currentVersion.pattern ?? compilePattern(versioning)
  const hit = matchVersion(raw, pattern)
  if (!hit) throw new Error(`no se encontró la versión en ${rel}`)
  // Reemplaza solo la versión dentro del match: si el pattern no captura, el
  // texto alrededor (`version = "..."`) se conserva.
  const versionInMatch = hit.captured ?? extractVersion(hit.match[0])
  const replacedMatch = versionInMatch
    ? hit.match[0].replace(versionInMatch, next)
    : next
  const replaced = raw.slice(0, hit.match.index) + replacedMatch + raw.slice(hit.match.index + hit.match[0].length)
  await writeFile(join(cwd, rel), replaced, 'utf8')
  return {
    available: true,
    provider,
    version: next,
    previous: currentVersion.version,
    files: [rel],
    changed: true,
  }
}
