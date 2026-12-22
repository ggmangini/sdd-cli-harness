import fsExtra from 'fs-extra'
import { join } from 'path'
import simpleGit from 'simple-git'
import { loadHarnessConfig, saveHarnessConfig } from '../config/loader.js'
import {
  TOOLING_GENERATED_PATHS,
  TOOLING_MANIFEST_FILE,
  writeToolingManifest,
} from '../project/tooling.js'
import {
  backupFiles,
  restoreBackups,
  backupStamp,
} from './files.js'

const { pathExists, readFile, writeFile } = fsExtra

function splitLines(raw) {
  return String(raw ?? '').split(/\r?\n/).map(s => s.trim()).filter(Boolean)
}

export async function updateGitignore(cwd, additions) {
  const file = join(cwd, '.gitignore')
  const current = await pathExists(file) ? await readFile(file, 'utf8').catch(() => '') : ''
  const lines = new Set(splitLines(current))
  const missing = (additions ?? []).filter(entry => !lines.has(entry))
  if (missing.length === 0) return []
  const next = `${current.trimEnd()}${current.trim() ? '\n' : ''}# harness setup\n${missing.join('\n')}\n`
  await writeFile(file, next, 'utf8')
  return missing
}

export async function gitRmCached(cwd, files) {
  if (!files.length) return []
  const git = simpleGit(cwd)
  if (!await git.checkIsRepo().catch(() => false)) return []
  const removed = []
  for (let i = 0; i < files.length; i += 100) {
    const chunk = files.slice(i, i + 100)
    try {
      await git.raw(['rm', '--cached', '-f', '--ignore-unmatch', '--', ...chunk])
      removed.push(...chunk)
    } catch {
      // Si un chunk falla, se intenta archivo por archivo para no abortar el
      // resto de la migración. `reset` limpia estados unmerged (DU/A) que
      // `git rm --cached` solo no puede resolver (A-14).
      for (const file of chunk) {
        try {
          await git.raw(['reset', '-q', '--', file]).catch(() => {})
          await git.raw(['rm', '--cached', '-f', '--ignore-unmatch', '--', file])
          removed.push(file)
        } catch { /* no trackeado o ya removido */ }
      }
    }
  }
  return removed
}

function nextProjectFromPlan(config, plan) {
  const nextProject = { ...(config?.project ?? {}) }
  if (plan.base_branch) nextProject.base_branch = plan.base_branch
  nextProject.source_paths = plan.source_paths
  nextProject.source_exceptions = plan.source_exceptions
  nextProject.non_source_paths = plan.non_source_paths
  nextProject.branch_source = plan.branch_source
  nextProject.require_clean_base = plan.require_clean_base
  if (plan.merge_policy === 'pr' || plan.merge_policy === 'local') {
    nextProject.merge_policy = plan.merge_policy
  }
  // El alias legado deja de existir al aplicar: una sola fuente de verdad.
  delete nextProject.default_branch
  return nextProject
}

export async function applySetupPlan(cwd, plan, config, { backup = true } = {}) {
  const stamp = backupStamp()
  let backups = []
  if (backup) {
    backups = await backupFiles(cwd, ['harness.config.json', '.gitignore'], stamp)
  }

  const nextConfig = {
    ...config,
    project: nextProjectFromPlan(config, plan),
  }

  let removedFromIndex = []
  try {
    await saveHarnessConfig(nextConfig, cwd)
    const addedIgnore = await updateGitignore(cwd, plan.gitignore_additions)
    removedFromIndex = await gitRmCached(cwd, plan.git_rm_cached)
    // Setup no genera tooling: solo declara rutas. No debe afirmar que los
    // prompts existentes los escribió el CLI (A-01).
    const manifest = await writeToolingManifest(cwd, plan.tooling_paths ?? TOOLING_GENERATED_PATHS, { recordHashes: false })

    // Verificación: la config base debe volver a parsear con el schema del CLI.
    await loadHarnessConfig(cwd, { mergeLocal: false })

    return {
      backups: backups.map(b => b.dest),
      addedIgnore,
      removedFromIndex,
      manifest,
      config: nextConfig,
    }
  } catch (err) {
    // Rollback completo: el plan es atómico o no se aplica.
    await restoreBackups(cwd, backups)
    if (removedFromIndex.length > 0) {
      try {
        const git = simpleGit(cwd)
        if (await git.checkIsRepo().catch(() => false)) {
          for (let i = 0; i < removedFromIndex.length; i += 100) {
            await git.raw(['reset', '--', ...removedFromIndex.slice(i, i + 100)]).catch(() => {})
          }
        }
      } catch { /* el índice se puede recuperar del backup/commit */ }
    }
    throw err
  }
}

export { TOOLING_MANIFEST_FILE }
