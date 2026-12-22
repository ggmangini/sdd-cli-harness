import { readRawJson, writeRawJson, backupFile, hasContent } from './base.js'

const CONFIG = 'harness.config.json'

function defaultEnvName(raw) {
  return raw?.qa?.default_environment ?? 'local'
}

// Entorno plano → multi-entorno: copia `qa.environment` a
// `qa.environments[default_environment]`. Mantiene el plano como fallback
// (M21.2), así que es aditivo y no cambia el resultado resuelto.
export const envFlatToMulti = {
  id: 'env-flat-to-multi',
  reversible: true,

  async detect(cwd) {
    const raw = await readRawJson(cwd, CONFIG)
    if (!raw) return false
    const env = raw.qa?.environment
    if (!hasContent(env)) return false
    const envs = raw.qa?.environments ?? {}
    return !envs[defaultEnvName(raw)]
  },

  async plan(cwd) {
    const raw = await readRawJson(cwd, CONFIG)
    const env = defaultEnvName(raw)
    return {
      actions: [`copia qa.environment → qa.environments.${env}`],
      warnings: [],
    }
  },

  async apply(cwd) {
    const raw = await readRawJson(cwd, CONFIG)
    if (!raw) return { applied: false }
    const env = raw.qa?.environment
    if (!hasContent(env)) return { applied: false }
    const backup = await backupFile(cwd, CONFIG)
    const name = defaultEnvName(raw)
    raw.qa.environments = { ...(raw.qa.environments ?? {}) }
    raw.qa.environments[name] = { ...(raw.qa.environments[name] ?? {}), ...env }
    await writeRawJson(cwd, CONFIG, raw)
    return { applied: true, backup }
  },

  async verify(cwd) {
    const raw = await readRawJson(cwd, CONFIG)
    if (!raw) return true
    const env = raw.qa?.environment
    if (!hasContent(env)) return true
    return Boolean(raw.qa?.environments?.[defaultEnvName(raw)])
  },
}
