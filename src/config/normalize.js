import { createHash } from 'crypto'

// Normalización de configuración y aliases legacy.
//
// Reglas (sección 18 del plan):
// - Los aliases legacy son de LECTURA: se elevan a la forma v2 sin borrar la
//   clave legacy en memoria, para que los consumidores que aún leen la forma
//   plana sigan funcionando. La migración a v2 (WP1 + migración `config-v1-to-v2`)
//   elimina las dos formas al escribir.
// - `null` en campos derivados significa "usar la capa inferior".

// Aliases legacy → v2. Mapa: [claveLegacy, claveV2].
const QA_ALIASES = [
  ['test_command', 'command'],
  ['test_timeout_ms', 'timeout_ms'],
  ['test_result_file', 'result_file'],
  ['test_result_format', 'result_format'],
]

export function normalizeConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
  const out = structuredClone(raw)

  // project.default_branch → project.base_branch (alias legado).
  if (out.project && typeof out.project === 'object') {
    if (out.project.base_branch === undefined && out.project.default_branch !== undefined) {
      out.project.base_branch = out.project.default_branch
    }
  }

  // qa.test_* → qa.runner.* (aliases de lectura).
  if (out.qa && typeof out.qa === 'object') {
    const qa = out.qa
    const runner = (qa.runner && typeof qa.runner === 'object') ? { ...qa.runner } : {}
    for (const [legacy, v2] of QA_ALIASES) {
      if (qa[legacy] !== undefined && runner[v2] === undefined) runner[v2] = qa[legacy]
    }
    if (Object.keys(runner).length > 0) qa.runner = runner
  }

  return out
}

// Forma v2 de escritura: elimina los aliases legacy. Se usa al persistir una
// vez que los consumidores leen solo la forma v2 (WP1). No muta el input.
export function toV2Config(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return config
  const out = structuredClone(config)
  if (out.project && typeof out.project === 'object') {
    delete out.project.default_branch
  }
  if (out.qa && typeof out.qa === 'object') {
    for (const [legacy] of QA_ALIASES) delete out.qa[legacy]
  }
  return out
}

// Serialización estable (claves ordenadas) para hashes deterministas.
export function stableStringify(value) {
  if (value === null || value === undefined) return 'null'
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort()
    return `{${keys.map(k => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

export function configSha256(value) {
  return createHash('sha256').update(stableStringify(value), 'utf8').digest('hex')
}
