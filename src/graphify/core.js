import fsExtra from 'fs-extra'
import { join } from 'path'
import { HARNESS_CORE_PATH } from '../config/global.js'

const { pathExists, readFile, readdir, stat } = fsExtra

const CATEGORY_DIRS = {
  components: 'component',
  lessons: 'lesson',
  guidelines: 'guideline',
  decisions: 'decision',
}

// Lista los artefactos reales del core global. No depende de Chroma: el disco
// es la fuente de verdad y el índice es una proyección.
export async function listCoreArtifacts({ root = HARNESS_CORE_PATH, category = null } = {}) {
  if (!await pathExists(root)) return []
  const dirs = category ? [`${category}s`] : Object.keys(CATEGORY_DIRS)
  const entries = []
  for (const dir of dirs) {
    const catPath = join(root, dir)
    if (!await pathExists(catPath)) continue
    const names = await readdir(catPath).catch(() => [])
    for (const name of names) {
      const namePath = join(catPath, name)
      if (!(await stat(namePath).catch(() => null))?.isDirectory()) continue
      const versions = await readdir(namePath).catch(() => [])
      for (const version of versions) {
        const versionPath = join(namePath, version)
        const coreMd = join(versionPath, '.core.md')
        if (!await pathExists(coreMd)) continue
        const meta = JSON.parse(await readFile(join(versionPath, 'meta.json'), 'utf8').catch(() => '{}'))
        entries.push({
          name,
          meta_name: meta.name ?? '',
          version,
          category: CATEGORY_DIRS[dir],
          status: meta.status ?? 'unknown',
          applies_to: meta.applies_to ?? null,
          source: meta.source ?? null,
          source_sha256: meta.source_sha256 ?? null,
          source_section_hash: meta.source_section_hash ?? null,
          source_version: meta.source_version ?? null,
          ticket_origin: meta.ticket_origin ?? null,
          artifact_sha256: meta.artifact_sha256 ?? null,
          related: Array.isArray(meta.related) ? meta.related : [],
          promoted_at: meta.promoted_at ?? null,
          retired_at: meta.retired_at ?? null,
          retired_reason: meta.retired_reason ?? null,
          path: versionPath,
        })
      }
    }
  }
  return entries.sort((a, b) =>
    `${a.category}/${a.name}/${a.version}`.localeCompare(`${b.category}/${b.name}/${b.version}`))
}

export async function readCoreArtifact(name, { root = HARNESS_CORE_PATH, category = null, version = null } = {}) {
  const entries = await listCoreArtifacts({ root, category })
  const matches = entries.filter(e => e.name === name)
  if (matches.length === 0) throw new Error(`Artefacto no encontrado en el core: ${name}`)
  let chosen = version
    ? matches.find(e => e.version === version)
    : (matches.find(e => e.status === 'active') ?? matches[matches.length - 1])
  if (!chosen) throw new Error(`Versión no encontrada para ${name}: ${version}`)
  const content = await readFile(join(chosen.path, '.core.md'), 'utf8')
  return { ...chosen, content }
}

export function filterCoreEntries(entries = [], { status = null, includeRetired = false } = {}) {
  if (status) return entries.filter(entry => entry.status === status)
  if (includeRetired) return entries
  return entries.filter(entry => entry.status !== 'retired')
}

export function formatCoreList(entries) {
  if (entries.length === 0) return '  (core vacío)'
  return entries.map(e =>
    `  [${e.category}] ${e.name} ${e.version} — ${e.status}` +
    (e.applies_to ? ` · ${e.applies_to}` : '') +
    (e.related?.length ? ` · relacionado: ${e.related.join(', ')}` : '')
  ).join('\n')
}
