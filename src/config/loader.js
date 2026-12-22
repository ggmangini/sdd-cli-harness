import fsExtra from 'fs-extra'
const { readFile, writeFile, pathExists } = fsExtra
import { join, dirname } from 'path'
import chalk from 'chalk'
import { HarnessConfigSchema, McpConfigSchema } from './schema.js'
import { normalizeConfig, toV2Config, configSha256 } from './normalize.js'

const CONFIG_FILE    = 'harness.config.json'
const CONFIG_LOCAL_FILE = 'harness.config.local.json'
const MCP_FILE       = 'mcp.config.json'
const GITIGNORE_FILE = '.gitignore'

// ─── Allowlist de escritura local (sección 18.1.1) ──────────────────────────
// `harness.config.local.json` solo puede tocar estas claves. `.*` = cualquier
// sufijo bajo la clave. Una clave prohibida en local no se aplica: gana shared.

export const LOCAL_ALLOWLIST = [
  'agents.runner',
  'deploy.targets',
  'graphify.chromadb_url',
  'graphify.ollama_url',
  'graphify.context.defer_dir',
  'qa.default_environment',
  'qa.environment',
  'qa.environments.local',
  'qa.runner.timeout_ms',
  'resources',
  'runtime.watchdog',
]

export function isLocalAllowed(path) {
  const p = String(path ?? '')
  return LOCAL_ALLOWLIST.some(entry => p === entry || p.startsWith(entry + '.'))
}

// ¿Tiene un subárbol al menos un descendiente permitido? Evita marcar como
// prohibido un nodo intermedio (`deploy`) cuyo hijo sí está permitido
// (`deploy.targets`).
function hasAllowedDescendant(obj, path) {
  if (!obj || typeof obj !== 'object') return false
  if (Array.isArray(obj)) return isLocalAllowed(path)
  return Object.entries(obj).some(([key, value]) => {
    const fullPath = path ? `${path}.${key}` : key
    return isLocalAllowed(fullPath) || hasAllowedDescendant(value, fullPath)
  })
}

// Filtra un objeto local dejando solo las claves permitidas. Devuelve el objeto
// permitido y la lista de claves prohibidas (paths en dot-notation, al nivel
// más alto posible).
export function filterLocalOverrides(local) {
  const forbidden = []
  function keep(obj, path) {
    if (!obj || typeof obj !== 'object') return undefined
    if (Array.isArray(obj)) return path && isLocalAllowed(path) ? structuredClone(obj) : undefined
    const out = {}
    for (const [key, value] of Object.entries(obj)) {
      const fullPath = path ? `${path}.${key}` : key
      if (isLocalAllowed(fullPath)) {
        out[key] = structuredClone(value)
        continue
      }
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        if (!hasAllowedDescendant(value, fullPath)) {
          forbidden.push(fullPath)
          continue
        }
        const sub = keep(value, fullPath)
        if (sub && Object.keys(sub).length > 0) out[key] = sub
        continue
      }
      forbidden.push(fullPath)
    }
    return out
  }
  const allowed = keep(local ?? {}, '') ?? {}
  return { allowed, forbidden }
}

export function validateLocalOverrides(local) {
  const { allowed, forbidden } = filterLocalOverrides(local)
  return { allowed, forbidden, warnings: forbidden.length > 0 ? [] : [] }
}

function mergeConfig(base, override) {
  if (!override || typeof override !== 'object' || Array.isArray(override)) return override
  const out = { ...(base && typeof base === 'object' && !Array.isArray(base) ? base : {}) }
  for (const [key, value] of Object.entries(override)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      out[key] = mergeConfig(out[key], value)
    } else {
      out[key] = value
    }
  }
  return out
}

function parseHarness(raw, file = CONFIG_FILE) {
  const result = HarnessConfigSchema.safeParse(raw)
  if (!result.success) {
    const issues = result.error.issues.map(i => `  ${i.path.join('.')}: ${i.message}`).join('\n')
    throw new Error(`${file} is invalid:\n${issues}`)
  }
  return result.data
}

// ─── Carga por capas ─────────────────────────────────────────────────────────

export async function loadEffectiveConfig(cwd = process.cwd(), { includeLocal = true, ci = null } = {}) {
  const configPath = join(cwd, CONFIG_FILE)
  if (!await pathExists(configPath)) {
    throw new Error(
      `${CONFIG_FILE} not found. Run ${chalk.cyan('harness init')} to set up this project.`
    )
  }
  const sharedRaw = normalizeConfig(
    JSON.parse((await readFile(configPath, 'utf8')).replace(/^\uFEFF/, ''))
  )

  const isCi = ci === null ? (process.env.CI === 'true' || process.env.CI === '1') : ci
  const allowLocalInCi = process.env.HARNESS_ALLOW_LOCAL_CONFIG === '1'
  const useLocal = includeLocal && (!isCi || allowLocalInCi)

  let localRaw = null
  if (useLocal) {
    const localPath = join(cwd, CONFIG_LOCAL_FILE)
    if (await pathExists(localPath)) {
      let parsed
      try {
        parsed = JSON.parse((await readFile(localPath, 'utf8')).replace(/^\uFEFF/, ''))
      } catch (err) {
        throw new Error(`${CONFIG_LOCAL_FILE} is invalid: ${err.message}`)
      }
      const normalized = normalizeConfig(parsed)
      const { allowed, forbidden } = filterLocalOverrides(normalized)
      localRaw = allowed
      if (forbidden.length > 0) {
        console.warn(chalk.yellow(
          `⚠ ${CONFIG_LOCAL_FILE}: claves no permitidas en local (se ignoran; gana shared): ` +
          forbidden.join(', ')
        ))
      }
    }
  }

  const effective = localRaw ? mergeConfig(sharedRaw, localRaw) : sharedRaw
  const effectiveParsed = parseHarness(effective)

  return {
    shared: parseHarness(sharedRaw),
    local: localRaw ?? {},
    effective: effectiveParsed,
    hashes: {
      shared_sha256: configSha256(sharedRaw),
      local_sha256: localRaw ? configSha256(localRaw) : null,
    },
  }
}

// Compatibilidad: devuelve la config efectiva (mergeada). Sigue siendo el punto
// de entrada para la mayoría de comandos.
export async function loadHarnessConfig(cwd = process.cwd(), { mergeLocal = true } = {}) {
  const { effective } = await loadEffectiveConfig(cwd, { includeLocal: mergeLocal })
  return effective
}

// ─── Load mcp.config.json ───────────────────────────────────────────────────

export async function loadMcpConfig(cwd = process.cwd()) {
  const mcpPath = join(cwd, MCP_FILE)
  if (!await pathExists(mcpPath)) {
    throw new Error(
      `${MCP_FILE} not found.\n\n` +
      `Create it with your Jira credentials:\n` +
      `{\n` +
      `  "jira": {\n` +
      `    "base_url": "https://yourcompany.atlassian.net",\n` +
      `    "email": "you@company.com",\n` +
      `    "token": "your-api-token"\n` +
      `  }\n` +
      `}`
    )
  }

  await ensureMcpInGitignore(cwd)

  const raw = JSON.parse((await readFile(mcpPath, 'utf8')).replace(/^\uFEFF/, ''))
  const result = McpConfigSchema.safeParse(raw)
  if (!result.success) {
    const issues = result.error.issues.map(i => `  ${i.path.join('.')}: ${i.message}`).join('\n')
    throw new Error(`${MCP_FILE} is invalid or incomplete:\n${issues}`)
  }
  return result.data
}

// ─── Resolve project root (sube desde subdirectorios) ───────────────────────
// Si corres desde un subdir del proyecto, el CLI operaba sobre un cwd sin
// estado y divergía en silencio. Se usa la raíz con harness.config.json;
// sin cambios si el cwd ya es la raíz.
export async function resolveProjectRoot(startDir = process.cwd()) {
  let dir = startDir
  while (true) {
    if (await pathExists(join(dir, CONFIG_FILE))) return dir
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

// ─── Load both ──────────────────────────────────────────────────────────────

export async function loadConfig(cwd = process.cwd()) {
  const [harness, mcp] = await Promise.all([
    loadHarnessConfig(cwd),
    loadMcpConfig(cwd),
  ])
  return { harness, mcp }
}

// ─── Save harness config ────────────────────────────────────────────────────

export async function saveHarnessConfig(config, cwd = process.cwd()) {
  const configPath = join(cwd, CONFIG_FILE)
  // Nunca se escriben las dos formas: normaliza aliases y persiste v2-only.
  const body = JSON.stringify(toV2Config(normalizeConfig(config)), null, 2) + '\n'
  assertNoCredentials(body, CONFIG_FILE)
  await writeFile(configPath, body, 'utf8')
}

// Overlay local: solo claves de la allowlist. Setup escribe acá los valores de
// máquina (targets SSH, overrides de entorno).
export async function saveLocalConfig(config, cwd = process.cwd()) {
  const { forbidden } = filterLocalOverrides(config)
  if (forbidden.length > 0) {
    throw new Error(
      `${CONFIG_LOCAL_FILE}: claves no permitidas en local: ${forbidden.join(', ')}. ` +
      'Movélas a harness.config.json (shared) o a mcp.config.json (secretos).'
    )
  }
  const localPath = join(cwd, CONFIG_LOCAL_FILE)
  const body = JSON.stringify(toV2Config(normalizeConfig(config)), null, 2) + '\n'
  assertNoCredentials(body, CONFIG_LOCAL_FILE)
  await writeFile(localPath, body, 'utf8')
  await ensureLocalConfigInGitignore(cwd)
}

export async function loadLocalConfig(cwd = process.cwd()) {
  const localPath = join(cwd, CONFIG_LOCAL_FILE)
  if (!await pathExists(localPath)) return null
  return JSON.parse((await readFile(localPath, 'utf8')).replace(/^\uFEFF/, ''))
}

// ─── Save mcp config ────────────────────────────────────────────────────────

export async function saveMcpConfig(config, cwd = process.cwd()) {
  const mcpPath = join(cwd, MCP_FILE)
  await writeFile(mcpPath, JSON.stringify(config, null, 2) + '\n', 'utf8')
  await ensureMcpInGitignore(cwd)
}

// ─── Ensure mcp.config.json is in .gitignore ────────────────────────────────

async function ensureGitignoreEntry(cwd, entry) {
  const gitignorePath = join(cwd, GITIGNORE_FILE)

  let content = ''
  if (await pathExists(gitignorePath)) {
    content = await readFile(gitignorePath, 'utf8')
  }

  if (!content.split('\n').some(line => line.trim() === entry)) {
    const newContent = content.endsWith('\n') || content === ''
      ? content + entry + '\n'
      : content + '\n' + entry + '\n'
    await writeFile(gitignorePath, newContent, 'utf8')
    console.log(chalk.yellow(`⚠ Added ${entry} to .gitignore`))
  }
}

export async function ensureMcpInGitignore(cwd = process.cwd()) {
  return ensureGitignoreEntry(cwd, MCP_FILE)
}

export async function ensureLocalConfigInGitignore(cwd = process.cwd()) {
  return ensureGitignoreEntry(cwd, CONFIG_LOCAL_FILE)
}

// ─── Validate no credentials in content ─────────────────────────────────────

export function assertNoCredentials(content, filename) {
  const CREDENTIAL_PATTERNS = [
    /ghp_[a-zA-Z0-9]{36}/,           // GitHub PAT
    /ATATT[a-zA-Z0-9]{40,}/,          // Jira API token
    /Bearer\s+[a-zA-Z0-9\-._~+/]+=*/, // Generic Bearer
    /"token"\s*:\s*"[^"]{10,}"/,      // JSON token field
    /"password"\s*:\s*"[^"]+"/,       // JSON password field
  ]
  for (const pattern of CREDENTIAL_PATTERNS) {
    if (pattern.test(content)) {
      throw new Error(
        `Security violation: ${filename} appears to contain credentials. ` +
        `Credentials must only be stored in ${MCP_FILE}.`
      )
    }
  }
}
