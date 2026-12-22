import fsExtra from 'fs-extra'
import { join } from 'path'
import { createHash } from 'crypto'

const { pathExists, readFile, writeFile, ensureDir, remove } = fsExtra

// ─── Escritura segura de specs ────────────────────────────────────────────────
// `start` regenera specs en cada rerun. Un rerun por arquitectura, discovery o
// corrección no debe destruir el trabajo de spec_author/humano. Regla:
// - Sin `outputHashes` (llamadores legacy): `only` sobrescribe lo indicado.
// - Con `outputHashes`: solo se regenera si el contenido actual coincide con el
//   último contenido escrito por el CLI; si fue refinado se preserva y se marca
//   `refined` para que `start` registre `stale` y no lo pise en futuros reruns.
// `--force-specs` sobrescribe siempre. Las `.generated.md` viejas se limpian.

export const SPEC_FILES = ['requirements', 'design', 'tasks']

export function contentHash(text) {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex')
}

export async function writeSpecsSafely(specsDir, specs, { force = false, only = null, outputHashes = null } = {}) {
  await ensureDir(specsDir)
  const written = []
  const preserved = []
  const refined = []
  const removed = []

  for (const name of SPEC_FILES) {
    const content = specs?.[name]
    if (typeof content !== 'string' || !content.trim()) continue

    const target = join(specsDir, `${name}.md`)
    const generated = join(specsDir, `${name}.generated.md`)
    const exists = await pathExists(target)
    const current = exists ? await readFile(target, 'utf8').catch(() => '') : ''
    const selected = only ? only.has(name) : false

    // Las copias .generated.md son artefactos obsoletos del CLI: no se crean
    // y se limpian en cualquier rerun.
    if (await pathExists(generated)) {
      await remove(generated)
      removed.push(generated)
    }

    const hasOutputHashes = outputHashes && typeof outputHashes === 'object' && !Array.isArray(outputHashes)
    const matchesCliContent = hasOutputHashes &&
      Boolean(outputHashes[name]) &&
      contentHash(current) === outputHashes[name]

    if (!exists || !current.trim() || force) {
      await writeFile(target, content, 'utf8')
      written.push(target)
      continue
    }

    if (selected) {
      if (!hasOutputHashes || matchesCliContent) {
        await writeFile(target, content, 'utf8')
        written.push(target)
        continue
      }
      preserved.push({ existing: target, name, reason: 'refined' })
      refined.push({ existing: target, name })
      continue
    }

    preserved.push({ existing: target, name, reason: 'not_selected' })
  }

  return { written, preserved, refined, removed }
}
