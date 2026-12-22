import { normalizeConfig } from '../config/normalize.js'
import { readRawJson, writeRawJson, backupFile } from './base.js'

const CONFIG = 'harness.config.json'

// config v1 → v2: eleva los aliases legacy a `qa.runner` y escribe
// `config_version: 2`. Al ser aditiva (`normalizeConfig` conserva el alias),
// los consumidores legacy siguen funcionando hasta WP1. Idempotente.
export const configV1ToV2 = {
  id: 'config-v1-to-v2',
  reversible: true,

  async detect(cwd) {
    const raw = await readRawJson(cwd, CONFIG)
    if (!raw) return false
    if (raw.config_version !== 2) return true
    const qa = raw.qa ?? {}
    const runner = qa.runner ?? {}
    // Alias legacy sin contraparte v2: pendiente de normalizar.
    if (qa.test_command !== undefined && runner.command === undefined) return true
    if (qa.test_timeout_ms !== undefined && runner.timeout_ms === undefined) return true
    if (qa.test_result_file !== undefined && runner.result_file === undefined) return true
    if (qa.test_result_format !== undefined && runner.result_format === undefined) return true
    if (raw.project?.default_branch !== undefined && raw.project?.base_branch === undefined) return true
    return false
  },

  async plan() {
    return {
      actions: ['normaliza aliases legacy a qa.runner', 'escribe config_version: 2'],
      warnings: [],
    }
  },

  async apply(cwd) {
    const raw = await readRawJson(cwd, CONFIG)
    if (!raw) return { applied: false }
    const backup = await backupFile(cwd, CONFIG)
    const next = normalizeConfig(raw)
    next.config_version = 2
    await writeRawJson(cwd, CONFIG, next)
    return { applied: true, backup }
  },

  async verify(cwd) {
    const raw = await readRawJson(cwd, CONFIG)
    return Boolean(raw && raw.config_version === 2)
  },
}
