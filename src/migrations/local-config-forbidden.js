import { loadLocalConfig, filterLocalOverrides } from '../config/loader.js'
import { writeRawJson, backupFile } from './base.js'

const LOCAL = 'harness.config.local.json'

// Claves prohibidas en `harness.config.local.json`: se reportan y se remueven
// (con backup), sin pisar shared. El valor correcto debe ir a shared (contrato)
// o a mcp.config.json (secretos).
export const localConfigForbidden = {
  id: 'local-config-forbidden',
  reversible: true,

  async detect(cwd) {
    const local = await loadLocalConfig(cwd).catch(() => null)
    if (!local) return false
    return filterLocalOverrides(local).forbidden.length > 0
  },

  async plan(cwd) {
    const local = await loadLocalConfig(cwd).catch(() => null) ?? {}
    const { forbidden } = filterLocalOverrides(local)
    return {
      actions: [`remueve claves no permitidas de local: ${forbidden.join(', ')}`],
      warnings: ['Mové esas claves a harness.config.json (shared) o mcp.config.json (secretos).'],
    }
  },

  async apply(cwd) {
    const local = await loadLocalConfig(cwd).catch(() => null)
    if (!local) return { applied: false }
    const { allowed, forbidden } = filterLocalOverrides(local)
    if (forbidden.length === 0) return { applied: false }
    const backup = await backupFile(cwd, LOCAL)
    await writeRawJson(cwd, LOCAL, allowed)
    return { applied: true, backup, removed: forbidden }
  },

  async verify(cwd) {
    const local = await loadLocalConfig(cwd).catch(() => null)
    if (!local) return true
    return filterLocalOverrides(local).forbidden.length === 0
  },
}
