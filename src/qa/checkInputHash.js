import fsExtra from 'fs-extra'
import { join } from 'path'
import { createHash } from 'crypto'
import { artifactTokens, looksLikePath } from './impact.js'

const { pathExists, readFile, readdir } = fsExtra
const SKIP_DIRS = new Set(['.git', 'node_modules', '.harness', 'dist', 'build', 'coverage', '.next', '.turbo'])

function sha(value) {
  return createHash('sha256').update(String(value ?? '')).digest('hex')
}

function normalize(path) {
  return String(path ?? '').replace(/\\/g, '/').replace(/^\.\//, '').trim()
}

function globToRegExp(pattern) {
  const escaped = normalize(pattern)
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\u0001')
    .replace(/\*/g, '[^/]*')
    .replace(/\u0001/g, '.*')
  return new RegExp(`^${escaped}$`)
}

async function walkFiles(cwd, dir = '', out = []) {
  let entries = []
  try { entries = await readdir(join(cwd, dir), { withFileTypes: true }) } catch { return out }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue
    const rel = dir ? `${dir}/${entry.name}` : entry.name
    if (entry.isDirectory()) await walkFiles(cwd, rel, out)
    else out.push(rel)
  }
  return out
}

async function hashFile(cwd, rel) {
  try {
    return sha(await readFile(join(cwd, rel)))
  } catch {
    return 'missing'
  }
}

export function resolveTestInputs(test = {}, { impl = null } = {}) {
  const inputs = test?.inputs
  if (inputs !== undefined && inputs !== null) {
    if (Array.isArray(inputs)) return inputs.map(normalize).filter(Boolean)
    if (Array.isArray(inputs.files)) return inputs.files.map(normalize).filter(Boolean)
    return []
  }

  // artifact es la dependencia declarada para impacto. Si no hay inputs,
  // se usa también para reuso: rutas/globs directos; directorios -> dir/**.
  const paths = artifactTokens(test).filter(looksLikePath)
  if (paths.length > 0) {
    const out = []
    for (const token of paths) {
      const norm = normalize(token).replace(/\/+$/, '')
      if (!norm) continue
      const last = norm.split('/').pop() ?? ''
      const hasExt = /\.[a-z0-9]{1,8}$/i.test(last)
      if (norm.includes('*') || hasExt) out.push(norm)
      else out.push(norm, `${norm}/**`)
    }
    return [...new Set(out)]
  }

  // Último fallback: solo archivos de producto declarados en impl; los
  // artefactos del ticket (progress/*, estado/evidencia) no son inputs de
  // ejecución y no deben invalidar tests live sin inputs explícitos.
  const files = Array.isArray(impl?.files_modified) ? impl.files_modified : []
  return files.map(normalize).filter(file => file && !isTicketArtifactInput(file))
}

function isTicketArtifactInput(file) {
  const norm = normalize(file)
  return norm.startsWith('progress/') ||
    norm.startsWith('docs/') ||
    norm.startsWith('.harness/') ||
    norm.startsWith('.claude/') ||
    norm.startsWith('.opencode/') ||
    norm === 'feature_list.json' ||
    norm === 'harness.config.local.json' ||
    norm === '.env' ||
    norm.startsWith('.env.')
}

function declaredInputs(test, { impl = null } = {}) {
  const inputs = test?.inputs
  const env = inputs && !Array.isArray(inputs) && Array.isArray(inputs.env) ? inputs.env : []
  return {
    files: resolveTestInputs(test, { impl }),
    env,
    tools: inputs && !Array.isArray(inputs) && Array.isArray(inputs.tools) ? inputs.tools : [],
    services: inputs && !Array.isArray(inputs) && Array.isArray(inputs.services) ? inputs.services : [],
  }
}

async function inputHashes(test, cwd, { allFiles = null, impl = null } = {}) {
  const { files, env } = declaredInputs(test, { impl })
  const hashes = {}
  if (files.length > 0) {
    const list = allFiles ?? await walkFiles(cwd)
    for (const pattern of files) {
      const norm = normalize(pattern)
      if (!norm.includes('*')) {
        hashes[norm] = await hashFile(cwd, norm)
        continue
      }
      const re = globToRegExp(norm)
      for (const file of list) {
        if (!re.test(file)) continue
        hashes[file] = await hashFile(cwd, file)
      }
    }
  }
  const envHashes = {}
  for (const name of env) envHashes[name] = sha(process.env[name] ?? '')
  return { files: hashes, env: envHashes }
}

function sectionHashes(markdown, pattern) {
  const lines = String(markdown ?? '').split(/\r?\n/)
  const out = new Map()
  let current = null
  let body = []
  const flush = () => {
    if (current) out.set(current, sha(body.join('\n')))
  }
  for (const line of lines) {
    const match = line.match(pattern)
    if (match) {
      flush()
      current = match[1]
      body = [line]
    } else if (/^#{1,6}\s+/.test(line) && current) {
      flush()
      current = null
      body = []
    } else if (current) {
      body.push(line)
    }
  }
  flush()
  return out
}

function hashForRefs(refs, map) {
  const parts = []
  for (const ref of refs ?? []) {
    const id = String(ref).trim()
    if (!id) continue
    if (map.has(id)) {
      parts.push(`${id}:${map.get(id)}`)
      continue
    }
    for (const [key, value] of map) {
      if (key.startsWith(`${id}.`)) parts.push(`${key}:${value}`)
    }
  }
  return sha(parts.sort().join('|'))
}

export async function buildTestFingerprints(qaMatrix, featureId, cwd = process.cwd()) {
  const requirementsMd = await readFile(join(cwd, 'progress', featureId, 'specs', 'requirements.md'), 'utf8').catch(() => '')
  const tasksMd = await readFile(join(cwd, 'progress', featureId, 'specs', 'tasks.md'), 'utf8').catch(() => '')
  const architectureMd = await readFile(join(cwd, 'docs', 'architecture.md'), 'utf8').catch(() => '')
  const reqHashes = sectionHashes(requirementsMd, /^\s*(?:-\s*|#{1,6}\s*)(R\d+(?:\.\d+)?)\b/)
  const taskHashes = sectionHashes(tasksMd, /^\s*-\s*\[\s?[xX]?\s*\]\s*(T\d+)\b/)
  const decisionHashes = sectionHashes(architectureMd, /\b(DA-\d{3})\b/)

  const implRaw = await readFile(join(cwd, 'progress', featureId, 'impl.json'), 'utf8').catch(() => null)
  let impl = null
  if (implRaw) {
    try { impl = JSON.parse(implRaw.replace(/^\uFEFF/, '')) } catch { /* sin impl legible */ }
  }

  const tests = [...(qaMatrix?.automated_tests ?? []), ...(qaMatrix?.manual_tests ?? [])]
  const fingerprints = new Map()
  let allFiles = null
  for (const test of tests) {
    const name = String(test?.name ?? '').trim()
    if (!name) continue
    const contract = test?.contract ?? {}
    const declared = declaredInputs(test, { impl })
    if (declared.files.some(file => String(file).includes('*')) && allFiles === null) {
      allFiles = await walkFiles(cwd)
    }
    const inputs = await inputHashes(test, cwd, { allFiles, impl })
    const contractHash = sha(JSON.stringify({
      requirements: hashForRefs([...(test?.covers ?? []), ...(contract.requirements ?? [])], reqHashes),
      tasks: hashForRefs(contract.tasks ?? [], taskHashes),
      decisions: hashForRefs(contract.decisions ?? [], decisionHashes),
    }))
    const definition = sha(JSON.stringify({
      name,
      description: test?.description ?? '',
      steps: test?.steps ?? '',
      expected: test?.expected ?? '',
      covers: test?.covers ?? [],
      type: test?.type ?? null,
      basis: test?.basis ?? null,
      artifact: test?.artifact ?? '',
      checks: test?.checks ?? test?.check ?? null,
      cleanup: test?.cleanup ?? null,
      mutates: test?.mutates === true,
      requires_clean: test?.requires_clean === true,
    }))
    fingerprints.set(name, sha(JSON.stringify({ definition, inputs, contractHash })))
  }
  return fingerprints
}
