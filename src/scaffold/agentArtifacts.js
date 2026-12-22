import fsExtra from 'fs-extra'
import { join } from 'path'
import { getAgentRoles } from './agentRoles.js'
import { loadPromptOverrides } from './promptOverrides.js'
import { contentHash } from '../project/tooling.js'

const { pathExists, readFile, readdir, writeFile, copy, ensureDir, remove } = fsExtra

// Paths de tooling que `regenerate-agents` reescribe. Se usa para backup y
// para el chequeo de deriva en `doctor`.
export const AGENT_ARTIFACT_DIRS = [
  '.harness/agents/prompts',
  '.claude/agents',
  '.claude/commands',
  '.opencode/agents',
  '.opencode/commands',
  '.opencode/plugins/harness-watchdog',
  '.opencode/plugins/harness-questions',
  '.claude/hooks',
  '.harness/runtime',
]

// Compara los prompts generados por el CLI contra los que están en disco.
// No escribe nada. `different` incluye prompts personalizados o de una versión
// anterior; `missing` son roles sin archivo.
export async function checkAgentPrompts(cwd = process.cwd(), {
  contextDocs,
  contextDocsByRole = {},
  docMaintenance = {},
  docContracts = {},
  promptOverrides = null,
  manifestHashes = {},
} = {}) {
  const overrides = await loadPromptOverrides(cwd, promptOverrides)
  const roles = getAgentRoles({ contextDocs, contextDocsByRole, docMaintenance, docContracts, promptOverrides: overrides })
  const legacy = new Set(overrides.legacyRoles)
  const missing = []
  const different = []
  const legacyPrompts = []
  for (const [name, role] of Object.entries(roles)) {
    const rel = `.harness/agents/prompts/${name}.md`
    const file = join(cwd, '.harness', 'agents', 'prompts', `${name}.md`)
    if (!await pathExists(file)) {
      missing.push({ name, file })
      continue
    }
    const current = await readFile(file, 'utf8').catch(() => '')
    const known = manifestHashes?.[rel] ?? null
    const customized = !known || contentHash(current) !== known

    if (legacy.has(name)) {
      if (current === role.prompt) continue
      if (customized) {
        legacyPrompts.push({ name, file, rel })
        continue
      }
      // El archivo está marcado como override legacy, pero su hash coincide
      // con el último generado por el CLI: no es una personalización real.
      // Se puede actualizar sin perder contenido del proyecto.
      different.push({
        name,
        file,
        rel,
        expectedLength: role.prompt.length,
        actualLength: current.length,
        customized: false,
        legacy: true,
      })
      continue
    }

    if (current !== role.prompt) {
      different.push({
        name,
        file,
        rel,
        expectedLength: role.prompt.length,
        actualLength: current.length,
        customized,
      })
    }
  }
  return { missing, different, legacy: legacyPrompts, checked: Object.keys(roles).length }
}

// Copia el tooling de agentes antes de regenerarlo. Nunca toca el original.
// Retorna la ruta del backup, o null si no había nada que copiar.
async function ensureBackupIgnored(cwd) {
  const file = join(cwd, '.gitignore')
  const current = await pathExists(file) ? await readFile(file, 'utf8').catch(() => '') : ''
  if (current.split('\n').some(line => line.trim() === '.harness/agents/backup/')) return
  const next = `${current.trimEnd()}${current.trim() ? '\n' : ''}.harness/agents/backup/\n`
  await writeFile(file, next, 'utf8').catch(() => {})
}

async function pruneLegacyBackups(cwd) {
  const dir = join(cwd, '.harness', 'agents', 'backup')
  if (!await pathExists(dir)) return
  const entries = await readdir(dir).catch(() => [])
  for (const entry of entries) {
    if (entry === 'latest') continue
    await remove(join(dir, entry)).catch(() => {})
  }
}

export async function backupAgentArtifacts(cwd = process.cwd()) {
  // Un único snapshot, sobrescrito en cada regeneración. No acumula carpetas
  // con timestamp ni convierte el tooling en una pila de backups.
  await ensureBackupIgnored(cwd)
  await pruneLegacyBackups(cwd)
  const root = join(cwd, '.harness', 'agents', 'backup', 'latest')
  let copied = false
  await remove(root).catch(() => {})
  for (const rel of AGENT_ARTIFACT_DIRS) {
    const src = join(cwd, rel)
    if (!await pathExists(src)) continue
    await ensureDir(join(root, rel))
    await copy(src, join(root, rel), { overwrite: true, errorOnExist: false })
    copied = true
  }
  return copied ? root : null
}
