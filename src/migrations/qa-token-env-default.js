import { readRawJson, writeRawJson, backupFile } from './base.js'

const CONFIG = 'harness.config.json'
// Default que inyectaba el scaffold viejo en TODOS los proyectos. El CLI ya
// no asume una credencial única; este valor no es una declaración real del
// proyecto y se retira para no forzar un nombre de token.
const LEGACY_DEFAULT = 'HARNESS_API_TOKEN'

function legacyTargets(raw) {
  const targets = []
  const qa = raw?.qa ?? {}
  if (String(qa?.environment?.token_env ?? '').trim() === LEGACY_DEFAULT) {
    targets.push({ obj: qa.environment, key: 'token_env', path: 'qa.environment.token_env' })
  }
  for (const [name, env] of Object.entries(qa?.environments ?? {})) {
    if (String(env?.token_env ?? '').trim() === LEGACY_DEFAULT) {
      targets.push({ obj: env, key: 'token_env', path: `qa.environments.${name}.token_env` })
    }
  }
  return targets
}

export const qaTokenEnvDefault = {
  id: 'qa-token-env-default',
  reversible: true,

  async detect(cwd) {
    const raw = await readRawJson(cwd, CONFIG)
    if (!raw) return false
    return legacyTargets(raw).length > 0
  },

  async plan(cwd) {
    const raw = await readRawJson(cwd, CONFIG)
    const targets = raw ? legacyTargets(raw) : []
    return {
      actions: targets.length > 0
        ? [`quitar token_env legacy por defecto (${LEGACY_DEFAULT}) de ${targets.map(t => t.path).join(', ')}`]
        : [],
      warnings: targets.length > 0
        ? [`Si el proyecto realmente usa ${LEGACY_DEFAULT}, decláralo explícitamente en qa.environment.credentials[]`]
        : [],
    }
  },

  async apply(cwd) {
    const raw = await readRawJson(cwd, CONFIG)
    if (!raw) return { applied: false, removed: [] }
    const targets = legacyTargets(raw)
    if (targets.length === 0) return { applied: false, removed: [] }
    const backup = await backupFile(cwd, CONFIG)
    for (const target of targets) delete target.obj[target.key]
    await writeRawJson(cwd, CONFIG, raw)
    return { applied: true, removed: targets.map(t => t.path), backup }
  },

  async verify(cwd) {
    const raw = await readRawJson(cwd, CONFIG)
    if (!raw) return true
    return legacyTargets(raw).length === 0
  },
}
