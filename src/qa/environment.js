import { createHash } from 'crypto'

// Resuelve el entorno de checks del proyecto. La matriz no debe hardcodear
// contenedor/DB/schema/API/token: usa esta configuración o sus env vars.
export const QA_ENV_DEFAULTS = {
  container: '',
  database: '',
  schema: '',
  api_url: '',
  // Sin default: un proyecto puede usar ninguna, una o varias credenciales
  // (ver `credentials[]`). No se asume HARNESS_API_TOKEN.
  token_env: '',
  service: '',
}

function normalizedCredentials(config = {}) {
  const list = Array.isArray(config?.credentials) ? config.credentials : []
  return list.map(item => {
    if (typeof item === 'string') return { name: item.trim(), required: true }
    return {
      name: String(item?.name ?? '').trim(),
      required: item?.required !== false,
      ...(item?.probe ? { probe: String(item.probe) } : {}),
    }
  }).filter(item => item.name)
}

const ENV_ALIASES = {
  container: ['HARNESS_QA_CONTAINER', 'QA_CONTAINER'],
  database:  ['HARNESS_QA_DATABASE', 'QA_DATABASE'],
  schema:    ['HARNESS_QA_SCHEMA', 'QA_SCHEMA'],
  api_url:   ['HARNESS_QA_API_URL', 'QA_API_URL'],
  token_env: ['HARNESS_QA_TOKEN_ENV', 'QA_TOKEN_ENV'],
  service:   ['HARNESS_QA_SERVICE', 'QA_SERVICE'],
}

export function resolveQaEnvironment(harness = {}, env = process.env) {
  const configured = harness?.qa?.environment ?? {}
  const result = { ...QA_ENV_DEFAULTS }
  for (const key of Object.keys(QA_ENV_DEFAULTS)) {
    const direct = String(configured[key] ?? '').trim()
    if (direct) {
      result[key] = direct
      continue
    }
    const alias = (ENV_ALIASES[key] ?? []).map(name => String(env[name] ?? '').trim()).find(Boolean)
    if (alias) result[key] = alias
  }
  return result
}

export function describeQaEnvironment(harness = {}, env = process.env) {
  const qa = resolveQaEnvironment(harness, env)
  return [
    `container=${qa.container || '(sin configurar)'}`,
    `database=${qa.database || '(sin configurar)'}`,
    `schema=${qa.schema || '(sin configurar)'}`,
    `api_url=${qa.api_url || '(sin configurar)'}`,
    `token_env=${qa.token_env || '(sin configurar)'}`,
  ].join(' ')
}

// ─── Multi-entorno (M21.2) ──────────────────────────────────────────────────

const ENV_NAME_RE = /^[A-Z_][A-Z0-9_]*$/

function applyDeclared(result, declared) {
  for (const key of Object.keys(QA_ENV_DEFAULTS)) {
    const value = String(declared?.[key] ?? '').trim()
    if (value) result[key] = value
  }
}

function applyEnvVars(result, env) {
  for (const key of Object.keys(QA_ENV_DEFAULTS)) {
    const alias = (ENV_ALIASES[key] ?? []).map(name => String(env[name] ?? '').trim()).find(Boolean)
    if (alias && result[key] === QA_ENV_DEFAULTS[key]) result[key] = alias
  }
}

// Resolución multi-entorno (M21.2). Un entorno hereda del plano y solo
// sobreescribe lo declarado. `token_env` es nombre de variable, nunca valor.
export function resolveQaEnvironmentMulti({ config = {}, envName = null, env = process.env } = {}) {
  const qa = config?.qa ?? {}
  const flat = qa.environment ?? {}
  const environments = qa.environments ?? {}
  const selected = envName || String(env.HARNESS_QA_ENV ?? '').trim() || qa.default_environment || 'local'
  const overlay = environments[selected] ?? environments[qa.default_environment] ?? {}
  const result = { ...QA_ENV_DEFAULTS }
  applyDeclared(result, flat)
  applyDeclared(result, overlay)
  applyEnvVars(result, env)
  const credentialMap = new Map()
  for (const cred of normalizedCredentials(flat)) credentialMap.set(cred.name, cred)
  for (const cred of normalizedCredentials(overlay)) credentialMap.set(cred.name, cred)
  result.credentials = [...credentialMap.values()]
  let source = 'empty'
  if (Object.keys(overlay).length > 0) source = `environment:${selected}`
  else if (Object.keys(flat).length > 0) source = 'flat'
  else if (Object.values(ENV_ALIASES).some(names => names.some(n => String(env[n] ?? '').trim()))) source = 'env'
  return { values: result, environment: selected, source }
}

// Validación de forma y secretos (M21.3). No hace reachability.
// Huella estable del entorno para invalidar reuso cuando cambia el contenedor,
// DB, API, shell o plataforma. No guarda valores de secretos: solo el nombre
// de la variable de token.
export function environmentFingerprint({ config = {}, env = process.env, envName = null } = {}) {
  const resolved = resolveQaEnvironmentMulti({ config, envName, env })
  const payload = {
    environment: resolved.environment,
    source: resolved.source,
    shell: config?.qa?.shell ?? 'auto',
    platform: process.platform,
    values: {
      container: resolved.values.container,
      database: resolved.values.database,
      schema: resolved.values.schema,
      api_url: resolved.values.api_url,
      token_env: resolved.values.token_env,
      credentials: (resolved.values.credentials ?? []).map(item => item.name).sort(),
      service: resolved.values.service,
    },
  }
  const hash = createHash('sha256').update(JSON.stringify(payload), 'utf8').digest('hex')
  return { hash, payload, environment: resolved.environment, source: resolved.source }
}

export function validateQaEnvironment(values = {}) {
  const errors = []
  const warnings = []
  const url = String(values.api_url ?? '').trim()
  if (url && !/^https?:\/\/\S+$/i.test(url)) errors.push(`api_url inválida: ${url}`)
  const tokenEnv = String(values.token_env ?? '').trim()
  if (tokenEnv && !ENV_NAME_RE.test(tokenEnv)) errors.push(`token_env no es nombre de variable válido: ${tokenEnv}`)
  const schema = String(values.schema ?? '').trim()
  if (/(:\/\/|@|=)/.test(schema)) errors.push('schema no puede ser una cadena de conexión completa')
  for (const key of ['container', 'database', 'service']) {
    const value = String(values[key] ?? '')
    if (/(ghp_|ATATT|Bearer\s+|password=|token=|api[_-]?key=)/i.test(value)) {
      errors.push(`${key} contiene un posible secreto; usá *_env`)
    }
  }
  return { errors, warnings }
}
