import fsExtra from 'fs-extra'
import { join } from 'path'
import { createHash } from 'crypto'
import { reviewScopeHash, reviewScopeEntries } from '../qa/reviewScope.js'

const { readFile, writeFile, ensureDir } = fsExtra

// El CLI es el dueño del snapshot del review. El reviewer solo aprueba; no
// escribe hashes. Un review recién escrito puede nacer vigente sin que el
// prompt tenga que declarar campos internos.
export function reviewSnapshotPath(featureId, cwd = process.cwd()) {
  return join(cwd, 'progress', featureId, 'review_input.json')
}

function normalize(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null
  const { artifacts, ...contract } = json
  return contract
}

export async function implReviewHash(featureId, cwd = process.cwd()) {
  const file = join(cwd, 'progress', featureId, 'impl.json')
  try {
    const raw = await readFile(file, 'utf8')
    const obj = JSON.parse(raw.replace(/^\uFEFF/, ''))
    const contract = normalize(obj)
    if (contract) {
      return createHash('sha256').update(JSON.stringify(contract)).digest('hex')
    }
  } catch { /* cae al hash de archivo */ }
  try {
    return createHash('sha256').update(await readFile(file)).digest('hex')
  } catch {
    return null
  }
}

export async function writeReviewSnapshot(featureId, cwd = process.cwd()) {
  const [scopeHash, entries, implHash] = await Promise.all([
    reviewScopeHash(featureId, cwd).catch(() => null),
    reviewScopeEntries(featureId, cwd).catch(() => []),
    implReviewHash(featureId, cwd),
  ])
  if (!scopeHash) return null
  const snapshot = {
    feature: featureId,
    scope_hash: scopeHash,
    impl_hash: implHash,
    files: entries.map(entry => ({ path: entry.path, hash: entry.hash })),
    created_at: new Date().toISOString(),
  }
  const file = reviewSnapshotPath(featureId, cwd)
  await ensureDir(join(cwd, 'progress', featureId))
  await writeFile(file, JSON.stringify(snapshot, null, 2) + '\n', 'utf8')
  return snapshot
}

export async function readReviewSnapshot(featureId, cwd = process.cwd()) {
  const file = reviewSnapshotPath(featureId, cwd)
  try {
    return JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
  } catch {
    return null
  }
}
