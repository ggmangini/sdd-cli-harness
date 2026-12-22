import fsExtra from 'fs-extra'
import { join } from 'path'
import { createHash } from 'crypto'
import { isImpactIgnored } from './impact.js'

const { pathExists, readFile } = fsExtra

function sha(value) {
  return createHash('sha256').update(String(value ?? '')).digest('hex')
}

function normalize(path) {
  return String(path ?? '').replace(/\\/g, '/').replace(/^\.\//, '').trim()
}

// Huella de contenido del código declarado. No incluye `qa_matrix.json`,
// specs ni `tests_run`: esos cambian por revisión y no deben invalidar todos
// los tests. Solo entran archivos de `impl.files_modified` que no sean estado
// del ticket/tooling.
export async function codeHashForTicket(featureId, cwd = process.cwd()) {
  const raw = await readFile(join(cwd, 'progress', featureId, 'impl.json'), 'utf8').catch(() => null)
  if (!raw) return null
  let impl = null
  try {
    impl = JSON.parse(raw.replace(/^\uFEFF/, ''))
  } catch {
    return null
  }
  const files = [...new Set((Array.isArray(impl?.files_modified) ? impl.files_modified : [])
    .map(normalize)
    .filter(Boolean))]
    .filter(file => !isImpactIgnored(file))
    .sort()

  const entries = []
  for (const file of files) {
    let hash = 'missing'
    if (await pathExists(join(cwd, file))) {
      try {
        hash = sha(await readFile(join(cwd, file)))
      } catch {
        hash = 'unreadable'
      }
    }
    entries.push({ path: file, hash })
  }
  return sha(JSON.stringify(entries))
}
