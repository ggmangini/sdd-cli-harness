import fsExtra from 'fs-extra'
import { join } from 'path'
import { createHash } from 'crypto'
import simpleGit from 'simple-git'

const { pathExists, readdir, readFile } = fsExtra

const MAX_FILE_BYTES = 1024 * 1024

// Detección de CI (M20.1). No ejecuta nada: solo observa archivos y remote.
export async function detectCi(cwd = process.cwd()) {
  const files = []
  let provider = 'none'

  const wfDir = join(cwd, '.github', 'workflows')
  if (await pathExists(wfDir)) {
    const entries = await readdir(wfDir).catch(() => [])
    const yml = entries.filter(n => /\.ya?ml$/i.test(n)).map(n => `.github/workflows/${n}`)
    if (yml.length > 0) { provider = 'github'; files.push(...yml) }
  }

  if (provider === 'none' && await pathExists(join(cwd, '.gitlab-ci.yml'))) {
    provider = 'gitlab'
    files.push('.gitlab-ci.yml')
  }

  if (provider === 'none') {
    for (const name of ['azure-pipelines.yml', 'azure-pipelines.yaml']) {
      if (await pathExists(join(cwd, name))) { provider = 'azure'; files.push(name); break }
    }
  }

  let remote = null
  try {
    const git = simpleGit(cwd)
    const remotes = String(await git.raw(['remote']).catch(() => '')).split(/\r?\n/).map(s => s.trim())
    if (remotes.includes('origin')) remote = 'origin'
  } catch { /* no repo */ }

  return { provider, files, remote }
}

function hasPullRequestTrigger(text) {
  return /\bpull_request\b/i.test(text)
}

// Hash de la config de CI (M20.4): cambia cuando cambia provider o contenido de
// los archivos de CI, invalidando la reutilización de quality.
export async function computeCiConfigHash(cwd = process.cwd()) {
  const detected = await detectCi(cwd)
  const hash = createHash('sha256')
  hash.update(`provider:${detected.provider}`)
  for (const file of detected.files) {
    hash.update(`file:${file}`)
    hash.update(await readFile(join(cwd, file), 'utf8').catch(() => ''))
  }
  return hash.digest('hex')
}

// Extrae comandos de `run:` (incluye bloque escalar `run: |`), sin ejecutar.
export function extractRunCommands(text) {
  const out = []
  const lines = String(text ?? '').split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*-?\s*run:\s*(.*)$/.exec(lines[i])
    if (!m) continue
    let cmd = m[1].trim().replace(/^['"]|['"]$/g, '')
    if (['|', '>', '|-', '>-'].includes(cmd)) {
      const baseIndent = (lines[i].match(/^\s*/)?.[0] ?? '').length
      const block = []
      for (let j = i + 1; j < lines.length; j++) {
        if (!lines[j].trim()) { block.push(''); continue }
        const indent = (lines[j].match(/^\s*/)?.[0] ?? '').length
        if (indent <= baseIndent) break
        block.push(lines[j].replace(/^\s+/, ''))
      }
      cmd = block.join('\n').trim()
      i = Math.min(lines.length - 1, i + 1)
    }
    if (cmd) out.push(cmd)
  }
  return out
}

export function extractCiChecks(file, text, provider = 'github') {
  const checks = []
  if (provider === 'github' && !hasPullRequestTrigger(text)) return checks
  const commands = extractRunCommands(text)
  for (const command of commands) {
    checks.push({ name: null, command, required: false, source: file })
  }
  return checks
}

async function readLimited(cwd, file, maxBytes = MAX_FILE_BYTES) {
  const text = await readFile(join(cwd, file), 'utf8')
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new Error(`${file} excede ${maxBytes} bytes`)
  }
  return text
}

// Lee los checks del CI (M20.1). `requiredChecks` se inyecta desde branch
// protection (API con token); sin él, `required=false` y GitHub queda `no_token`.
// El parser YAML no ejecuta nada y respeta un límite de tamaño por archivo.
export async function readCiChecks({
  cwd = process.cwd(),
  provider = null,
  tokenEnv = null,
  requiredChecks = null,
  maxBytes = MAX_FILE_BYTES,
} = {}) {
  const detected = await detectCi(cwd)
  const prov = provider ?? detected.provider
  if (prov === 'none') return { status: 'no_ci', checks: [] }

  const files = detected.files.length > 0 ? detected.files : []
  let checks = []
  try {
    for (const file of files) {
      const text = await readLimited(cwd, file, maxBytes)
      checks.push(...extractCiChecks(file, text, prov))
    }
  } catch (err) {
    return { status: 'parse_error', checks: [], error: err.message }
  }

  let status = 'ok'
  if (Array.isArray(requiredChecks)) {
    checks = checks.map(c => ({
      ...c,
      required: requiredChecks.some(r => r === c.name || c.command.includes(r)),
    }))
  } else {
    checks = checks.map(c => ({ ...c, required: false }))
    // GitHub: required solo existe con branch protection (token). Sin token: advisory.
    if (prov === 'github') status = tokenEnv ? 'ok' : 'no_token'
  }

  return { status, checks }
}
