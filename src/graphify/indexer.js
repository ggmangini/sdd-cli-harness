import { addChunksToCollection, pruneCollection, getCollectionChunks, deleteCollectionIds } from './client.js'
import simpleGit from 'simple-git'
import { join } from 'path'
import { createHash } from 'crypto'
import fsExtra from 'fs-extra'
const { readFile, readdir, stat, pathExists, writeFile, ensureDir } = fsExtra
import chalk from 'chalk'
import { HARNESS_CORE_PATH } from '../config/global.js'
import {
  resolveCollections,
  generationCollections,
  SCHEMA_VERSION,
  CHUNKER_VERSION,
  CONTEXT_CACHE_VERSION,
  DEFAULT_EMBEDDING_MODEL,
  verifyGeneration,
} from './generations.js'
import { resolveProjectIdentity, resolveGraphifyTarget } from './target.js'

export const INDEX_STATE_FILE = '.harness/graphify-index.json'
const INDEX_LOCK_FILE = '.harness/graphify-index.lock'
const INDEX_LOCK_STALE_MS = 10 * 60 * 1000

async function acquireIndexLock(cwd) {
  const file = join(cwd, INDEX_LOCK_FILE)
  await ensureDir(join(cwd, '.harness'))
  const tryWrite = () => writeFile(file, String(process.pid), { encoding: 'utf8', flag: 'wx' })
  const release = async () => { await fsExtra.remove(file).catch(() => {}) }
  try {
    await tryWrite()
    return release
  } catch (err) {
    if (err.code !== 'EEXIST') return null
    const info = await stat(file).catch(() => null)
    // Lock huérfano: si el proceso murió, no bloquear el índice para siempre.
    if (info && Date.now() - info.mtimeMs > INDEX_LOCK_STALE_MS) {
      await fsExtra.remove(file).catch(() => {})
      try {
        await tryWrite()
        return release
      } catch {
        return null
      }
    }
    return null
  }
}

export function fileContentHash(content) {
  return createHash('sha256').update(String(content), 'utf8').digest('hex')
}

// Puro: qué archivos hay que re-embeder, cuáles no cambiaron y cuáles se
// borraron/excluyeron. `current` = [{ path, hash }].
export function planIncrementalIndex({ current = [], state = null } = {}) {
  const previous = state?.files ?? {}
  const changed = []
  const unchanged = []
  for (const item of current) {
    if (previous[item.path]?.hash === item.hash) unchanged.push(item.path)
    else changed.push(item.path)
  }
  const present = new Set(current.map(item => item.path))
  const removed = Object.keys(previous).filter(file => !present.has(file))
  return { changed, unchanged, removed }
}

async function loadIndexState(cwd) {
  try {
    const raw = await readFile(join(cwd, INDEX_STATE_FILE), 'utf8')
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''))
    return parsed && typeof parsed === 'object' && parsed.files ? parsed : null
  } catch {
    return null
  }
}

async function saveIndexState(cwd, state) {
  const file = join(cwd, INDEX_STATE_FILE)
  await ensureDir(join(cwd, '.harness'))
  await writeFile(file, JSON.stringify(state, null, 2) + '\n', 'utf8')
}

// Clasificador mínimo y project-agnostic: la categoría sale de la ruta. Si un
// proyecto necesita otra taxonomía, puede ajustar esta función sin tocar el
// indexador. queryLevel2 consulta component/decision/lesson/guideline.
export function categoryForFile(file) {
  const p = String(file ?? '').replace(/\\/g, '/').toLowerCase()
  if (/docs\/(architecture|adr|decision)/.test(p)) return 'decision'
  if (/docs\/(lecciones|lessons)/.test(p)) return 'lesson'
  if (/docs\/(conventions|guidelines)/.test(p)) return 'guideline'
  if (/^(src|app|lib|packages|services)\//.test(p)) return 'component'
  return 'general'
}

async function hooksMissing(cwd) {
  if (!await pathExists(join(cwd, '.git'))) return []
  const hooksDir = join(cwd, '.git', 'hooks')
  const missing = []
  for (const hook of ['post-commit', 'post-merge']) {
    const file = join(hooksDir, hook)
    if (!await pathExists(file)) { missing.push(hook); continue }
    const text = await readFile(file, 'utf8').catch(() => '')
    if (!text.includes('graphify-index')) missing.push(hook)
  }
  return missing
}

async function logIndexSummary(level, { indexed, chunks = 0, skipped, failed, failures, pruned = 0, unchanged = 0 }) {
  console.log(chalk.gray(
    `  [Graphify] Nivel ${level}: ${indexed} archivo(s), ${chunks} chunk(s), ` +
    `${unchanged} sin cambios, ${skipped} omitido(s), ${failed} fallo(s), ${pruned} purgado(s)`
  ))
  const list = failures ?? []
  const shown = list.length <= 20 ? list : list.slice(0, 20)
  for (const failure of shown) {
    console.log(chalk.yellow(`    - ${failure}`))
  }
  if (list.length > shown.length) {
    console.log(chalk.yellow(`    … y ${list.length - shown.length} fallo(s) más`))
  }
  if ((failed ?? 0) > 0) process.exitCode = 1
}

// Tooling generado por el CLI y estado de tickets: no es conocimiento del
// negocio y contamina el contexto semántico.
const INDEX_EXCLUDE_FILES = new Set([
  'AGENTS.md', 'CHECKPOINTS.md', 'CLAUDE.md', 'opencode.json',
  'harness.config.json', 'feature_list.json', 'mcp.config.json',
])

const GENERATED_DIRS = new Set([
  'test-results', 'playwright-report', 'coverage', 'dist', 'build',
  'out', 'target', '.next', '.cache',
])

export function isIndexableFile(file, { ticketIds = [] } = {}) {
  const norm = String(file ?? '').replace(/\\/g, '/').replace(/^\.\//, '')
  if (INDEX_EXCLUDE_FILES.has(norm)) return false
  if (norm === '.env' || norm.startsWith('.env.')) return false
  const parts = norm.split('/')
  if (parts.includes('node_modules')) return false
  if (norm.startsWith('progress/')) return false
  if (['.claude', '.opencode', '.harness', '.git'].includes(parts[0])) return false
  if (GENERATED_DIRS.has(parts[0])) return false
  // Specs legacy por ticket (`specs/<TICKET>/`) son estado, no conocimiento.
  const legacySpec = parts[0] === 'specs' && parts[1] && (
    ticketIds.includes(parts[1]) || /^[A-Z][A-Z0-9_]+-\d+$/.test(parts[1])
  )
  if (legacySpec) return false
  return true
}

async function loadTicketIds(cwd) {
  try {
    const raw = await readFile(join(cwd, 'feature_list.json'), 'utf8')
    const list = JSON.parse(raw)
    return [...new Set((Array.isArray(list) ? list : [])
      .map(f => f?.jira_id ?? f?.id)
      .filter(Boolean))]
  } catch {
    return []
  }
}

// Nivel 3: reindexa el core global (~/.harness_core). Los niveles 3/4 no
// vienen del repo del proyecto; level 3 sí se puede reconstruir desde los
// artefactos promovidos. Level 4 queda fuera hasta que exista un path
// corporativo configurado.
async function coreDiskEntries() {
  const entries = []
  if (!await pathExists(HARNESS_CORE_PATH)) return entries
  const categories = ['components', 'lessons', 'guidelines', 'decisions']
  for (const catDir of categories) {
    const catPath = join(HARNESS_CORE_PATH, catDir)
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
        const files = await readdir(versionPath).catch(() => [])
        const artifact = files.find(file => file !== '.core.md' && file !== 'meta.json') ?? null
        const meta = JSON.parse(await readFile(join(versionPath, 'meta.json'), 'utf8').catch(() => '{}'))
        entries.push({
          name,
          version,
          category: catDir.replace(/s$/, ''),
          coreMd,
          artifact: artifact ? join(versionPath, artifact) : null,
          meta,
        })
      }
    }
  }
  return entries
}

function coreBaseIds(entries = []) {
  const keep = new Set()
  for (const entry of entries) {
    keep.add(`${entry.name}_${entry.version}_core`)
    // Ids legacy (sin `_core`/`_artifact` ni `#chunk`) que sí existen en disco.
    keep.add(`${entry.name}_${entry.version}`)
    if (entry.artifact) keep.add(`${entry.name}_${entry.version}_artifact`)
  }
  return keep
}

export async function pruneCoreCollection() {
  const entries = await coreDiskEntries()
  const keepBaseIds = coreBaseIds(entries)
  // Preserva ids legacy que representan artefactos reales en disco; el
  // reindexado los reemplaza por los ids modernos (`*_core#N`).
  return pruneCollection('harness_core', { keepBaseIds, preserveLegacy: true }).catch(() => ({ deleted: 0 }))
}

export async function indexCore({ prune = false } = {}) {
  let indexed = 0
  let chunks = 0
  let skipped = 0
  let failed = 0
  const failures = []
  const entries = await coreDiskEntries()

  if (entries.length === 0) {
    console.log(chalk.gray(`  [Graphify] Core vacío o inexistente: ${HARNESS_CORE_PATH}`))
    const pruned = prune ? await pruneCoreCollection() : { deleted: 0 }
    return { indexed, skipped, failed, pruned: pruned.deleted ?? 0 }
  }

  for (const entry of entries) {
    const status = entry.meta?.status ?? 'active'
    try {
      chunks += await addChunksToCollection('harness_core', `${entry.name}_${entry.version}_core`, await readFile(entry.coreMd, 'utf8'), {
        name: entry.name,
        version: entry.version,
        category: entry.category,
        kind: 'core',
        status,
        project: 'harness_core',
        applies_to: entry.meta?.applies_to ?? null,
        related: Array.isArray(entry.meta?.related) ? entry.meta.related : [],
        promoted_at: entry.meta?.promoted_at ?? null,
      })
      // El id legacy sin base_id/chunk ya quedó reemplazado por los chunks modernos.
      await deleteCollectionIds('harness_core', [`${entry.name}_${entry.version}`]).catch(() => {})
      if (entry.artifact) {
        try {
          chunks += await addChunksToCollection('harness_core', `${entry.name}_${entry.version}_artifact`, await readFile(entry.artifact, 'utf8'), {
            name: entry.name,
            version: entry.version,
            category: entry.category,
            kind: 'artifact',
            status,
            project: 'harness_core',
            applies_to: entry.meta?.applies_to ?? null,
            related: Array.isArray(entry.meta?.related) ? entry.meta.related : [],
            promoted_at: entry.meta?.promoted_at ?? null,
          })
        } catch { /* binario/ilegible: la ficha igual queda indexada */ }
      }
      indexed++
    } catch (err) {
      failed++
      failures.push(`${entry.name}/${entry.version}: ${err.message}`)
    }
  }

  const { rebuildGraph } = await import('./graph.js')
  await rebuildGraph({ root: HARNESS_CORE_PATH }).catch(() => {})
  const pruned = prune ? await pruneCoreCollection() : { deleted: 0 }
  await logIndexSummary(3, { indexed, chunks, skipped, failed, failures, pruned: pruned.deleted ?? 0 })
  return { indexed, chunks, skipped, failed, pruned: pruned.deleted ?? 0 }
}

export async function indexProject(level = 2, cwd = process.cwd(), { reindex = false, generation = null, pruneCore = false } = {}) {
  if (level !== 2) return indexProjectUnlocked(level, cwd, { reindex, generation, pruneCore })
  const release = await acquireIndexLock(cwd)
  if (!release) {
    console.log(chalk.gray('  [Graphify] Ya hay una indexación en curso — omito este run'))
    return
  }
  try {
    return await indexProjectUnlocked(level, cwd, { reindex, generation, pruneCore })
  } finally {
    await release()
  }
}

async function indexProjectUnlocked(level = 2, cwd = process.cwd(), { reindex = false, generation = null, pruneCore = false } = {}) {
  if (level === 3) return indexCore({ prune: pruneCore })
  if (level !== 2) {
    console.log(chalk.yellow(
      '  [Graphify] Nivel 4 no soportado todavía: no hay path corporativo configurado. ' +
      'Usa level 2 (proyecto) o level 3 (core global).'
    ))
    process.exitCode = 1
    return
  }

  const missingHooks = await hooksMissing(cwd).catch(() => [])
  if (missingHooks.length > 0) {
    console.log(chalk.yellow(
      `  [Graphify] Hooks de indexación ausentes/desactualizados: ${missingHooks.join(', ')}. ` +
      'El índice no se actualizará solo; corre `harness doctor` o instala los hooks.'
    ))
  }

  let config = null
  try {
    const { loadHarnessConfig } = await import('../config/loader.js')
    config = await loadHarnessConfig(cwd)
  } catch { /* best-effort */ }
  const identity = resolveProjectIdentity(config)
  const projectId = identity.projectId
  if (!projectId) {
    console.log(chalk.red(
      '  [Graphify] Falta project.graphify_id, project.jira_project o project.name. ' +
      'No se indexa para no mezclar proyectos en "project_default".'
    ))
    process.exitCode = 1
    return
  }

  const git   = simpleGit(cwd)
  const files = new Set()
  const ticketIds = await loadTicketIds(cwd)

  // Indexar TODO el repo, no solo los últimos 20 commits. Incluye archivos
  // nuevos no versionados (p. ej. docs/core/*.md recién creados); `--exclude-standard`
  // respeta .gitignore.
  try {
    const raw = await git.raw(['ls-files'])
    raw.split('\n').map(l => l.trim()).filter(Boolean).forEach(f => files.add(f))
    const untracked = await git.raw(['ls-files', '--others', '--exclude-standard']).catch(() => '')
    untracked.split('\n').map(l => l.trim()).filter(Boolean).forEach(f => files.add(f))
  } catch { /* no es repo git */ }
  if (files.size === 0) {
    try {
      const raw = await git.raw(['log', '--pretty=format:', '--name-only', '-20'])
      raw.split('\n').map(l => l.trim()).filter(Boolean).forEach(f => files.add(f))
    } catch { /* sin historial */ }
  }

  const rawState = await loadIndexState(cwd)
  const target = await resolveGraphifyTarget({ cwd, config, state: rawState })
  if (!reindex && target.status !== 'ready' && target.status !== 'legacy') {
    console.log(chalk.red(
      `  [Graphify] No se puede indexar: ${target.warnings?.[0] ?? target.status}. ` +
      'Corr?: harness graphify-index --reindex'
    ))
    process.exitCode = 1
    return
  }
  const state = rawState?.project === projectId ? rawState : null
  const targetGeneration = reindex ? Number(generation ?? ((state?.active_generation ?? 1) + 1)) : null
  const staging = reindex ? generationCollections(projectId, targetGeneration) : null
  const collName = reindex ? staging.project : target.collections.project
  let indexed = 0
  let chunks = 0
  let skipped = 0
  let failed = 0
  const failures = []
  const processedBaseIds = new Set()

  // Estado por proyecto ya cargado arriba (rawState/state): el hash evita
  // re-embeder archivos sin cambios. En `reindex` se indexa todo.

  // Primera pasada: hash de todos los archivos indexables. Es barato comparado
  // con pedir embeddings; el coste real está en `plan.changed`.
  const current = []
  const hashByPath = new Map()
  for (const file of files) {
    const fullPath = join(cwd, file)
    if (!await pathExists(fullPath)) continue
    if (!isIndexableFile(file, { ticketIds })) { skipped++; continue }
    try {
      const content = await readFile(fullPath, 'utf8')
      const hash = fileContentHash(content)
      current.push({ path: file, hash })
      hashByPath.set(file, hash)
      processedBaseIds.add(file)
    } catch (err) {
      failed++
      failures.push(`${file}: ${err.message}`)
    }
  }

  const plan = planIncrementalIndex({ current, state: reindex ? null : state })
  const unchanged = plan.unchanged.length
  const nextFiles = {}
  for (const file of plan.unchanged) {
    if (state?.files?.[file]) nextFiles[file] = state.files[file]
  }

  for (const file of plan.changed) {
    try {
      const content = await readFile(join(cwd, file), 'utf8')
      const count = await addChunksToCollection(collName, file, content, {
        file,
        name: file.split('/').pop(),
        project: projectId,
        category: categoryForFile(file),
        indexed_at: new Date().toISOString(),
      })
      chunks += count
      nextFiles[file] = { hash: hashByPath.get(file), chunks: count }
      indexed++
    } catch (err) {
      // No se guarda estado del archivo fallido: el próximo run lo reintenta.
      failed++
      failures.push(`${file}: ${err.message}`)
    }
  }

  const nextState = {
    ...(state ?? {}),
    project: projectId,
    files: nextFiles,
    updated_at: new Date().toISOString(),
  }
  let activation = null
  if (reindex) {
    nextState.schema_version = SCHEMA_VERSION
    nextState.chunker_version = CHUNKER_VERSION
    nextState.context_cache_version = CONTEXT_CACHE_VERSION
    nextState.embedding_model = state?.embedding_model ?? DEFAULT_EMBEDDING_MODEL
    nextState.generations = { ...(state?.generations ?? {}) }
    // Verificar la staging ANTES de activar (M17.4). Si falla, la generación
    // queda `failed` y la anterior sigue activa.
    const documents = await getCollectionChunks(staging.project).catch(() => [])
    const verification = verifyGeneration({
      collection: staging.project,
      expectedCollection: staging.project,
      projectId,
      documents,
    })
    activation = verification
    nextState.generations[String(targetGeneration)] = {
      project_collection: staging.project,
      core_collection: staging.core,
      status: verification.ok ? 'active' : 'failed',
      verified_at: verification.ok ? new Date().toISOString() : null,
      problems: verification.ok ? [] : verification.problems,
    }
    if (verification.ok) {
      nextState.active_generation = targetGeneration
      for (const [key, gen] of Object.entries(nextState.generations)) {
        if (Number(key) !== targetGeneration && gen.status === 'active') gen.status = 'retired'
      }
      nextState.needs_reindex = false
      nextState.reindex_reasons = []
    } else {
      console.log(chalk.red(
        `  [Graphify] Generación ${targetGeneration} NO activada — verificación falló: ${verification.problems.join(', ')}`
      ))
      process.exitCode = 1
    }
  }
  await saveIndexState(cwd, nextState).catch(() => {})

  // Purga solo si el estado es nuevo o hay archivos que ya no se indexan.
  const pruned = (!state || plan.removed.length > 0)
    ? await pruneCollection(collName, {
      where: { project: projectId },
      keepBaseIds: processedBaseIds,
    }).catch(() => ({ deleted: 0 }))
    : { deleted: 0 }

  await logIndexSummary(2, {
    indexed, chunks, skipped, failed, failures, unchanged, pruned: pruned.deleted ?? 0,
  })
}
