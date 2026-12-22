import { execSync } from 'child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { pruneHarnessStashes } from '../../src/git/stashPrune.js'

const run = (cmd, cwd) => execSync(cmd, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'stash-prune-'))
  run('git init -q', dir)
  run('git config user.email t@t', dir)
  run('git config user.name t', dir)
  writeFileSync(join(dir, 'README.md'), 'v1\n')
  run('git add .', dir)
  run('git commit -q -m init', dir)
  return dir
}

function stash(dir, message = 'harness-auto-stash: dirty on main before checkout') {
  run(`git stash push -u -m "${message}"`, dir)
}

describe('stash prune seguro', () => {
  test('borra un stash cuyo contenido ya está en HEAD', async () => {
    const dir = makeRepo()
    try {
      writeFileSync(join(dir, 'README.md'), 'v2\n')
      stash(dir)
      writeFileSync(join(dir, 'README.md'), 'v2\n')
      run('git add .', dir)
      run('git commit -q -m v2', dir)

      const res = await pruneHarnessStashes(dir, { requireClean: true })
      expect(res.skipped).toBe(false)
      expect(res.dropped).toHaveLength(1)
      expect(res.dropped[0].reason).toContain('HEAD')
      expect(run('git stash list', dir)).toBe('')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('conserva un stash con cambios que no están en HEAD', async () => {
    const dir = makeRepo()
    try {
      writeFileSync(join(dir, 'README.md'), 'live work\n')
      stash(dir)
      const res = await pruneHarnessStashes(dir, { requireClean: true })
      expect(res.dropped).toEqual([])
      expect(res.kept).toHaveLength(1)
      expect(res.kept[0].reason).toContain('no está en HEAD')
      expect(run('git stash list', dir)).toContain('harness-auto-stash')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('A-14: borra un stash que solo contiene estado local', async () => {
    const dir = makeRepo()
    try {
      writeFileSync(join(dir, 'feature_list.json'), '[]\n')
      run('git add feature_list.json', dir)
      run('git commit -q -m state', dir)
      writeFileSync(join(dir, 'feature_list.json'), '[{"jira_id":"PROJ-1"}]\n')
      stash(dir)
      // El working tree actual es la proyección autoritativa.
      writeFileSync(join(dir, 'feature_list.json'), '[{"jira_id":"PROJ-1"},{"jira_id":"PROJ-2"}]\n')

      const res = await pruneHarnessStashes(dir, { requireClean: false, dryRun: true })
      expect(res.dropped).toHaveLength(1)
      expect(res.dropped[0].reason).toContain('solo estado local')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('nunca borra un stash con untracked', async () => {
    const dir = makeRepo()
    try {
      writeFileSync(join(dir, 'nuevo.txt'), 'untracked\n')
      stash(dir)
      const res = await pruneHarnessStashes(dir, { requireClean: true })
      expect(res.dropped).toEqual([])
      expect(res.kept[0].reason).toContain('untracked')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('no toca nada si el working tree está sucio', async () => {
    const dir = makeRepo()
    try {
      writeFileSync(join(dir, 'README.md'), 'stashed\n')
      stash(dir)
      writeFileSync(join(dir, 'README.md'), 'dirty live\n')
      const res = await pruneHarnessStashes(dir, { requireClean: true })
      expect(res.skipped).toBe(true)
      expect(run('git stash list', dir)).toContain('harness-auto-stash')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('dry-run no borra', async () => {
    const dir = makeRepo()
    try {
      writeFileSync(join(dir, 'README.md'), 'v2\n')
      stash(dir)
      writeFileSync(join(dir, 'README.md'), 'v2\n')
      run('git add .', dir)
      run('git commit -q -m v2', dir)
      const res = await pruneHarnessStashes(dir, { requireClean: true, dryRun: true })
      expect(res.dropped).toHaveLength(1)
      expect(res.dropped[0].dryRun).toBe(true)
      expect(run('git stash list', dir)).toContain('harness-auto-stash')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
