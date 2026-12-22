import { execSync } from 'child_process'
import { jest } from '@jest/globals'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { detectMergedInGit, reconcileClosureState, ensureOriginBase, resolveDetectionBase } from '../../src/git/mergeDetection.js'

jest.setTimeout(30000)

const run = (cmd, cwd) => execSync(cmd, { cwd, stdio: ['pipe', 'pipe', 'pipe'], encoding: 'utf8' })

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'harness-merge-detect-'))
  run('git init -q', dir)
  run('git config user.email t@t', dir)
  run('git config user.name t', dir)
  run('git checkout -q -b main', dir)
  writeFileSync(join(dir, 'README.md'), '# base\n')
  run('git add .', dir)
  run('git commit -q -m init', dir)
  return dir
}

describe('merge detection', () => {
  test('detecta branch mergeada en la base', async () => {
    const dir = makeRepo()
    try {
      run('git checkout -q -b PROJ-1', dir)
      writeFileSync(join(dir, 'one.txt'), 'one\n')
      run('git add .', dir)
      run('git commit -q -m "feat(PROJ-1): one"', dir)
      run('git checkout -q main', dir)
      run('git merge -q --no-ff PROJ-1 -m "merge PROJ-1"', dir)

      const res = await detectMergedInGit('PROJ-1', dir, { baseBranch: 'main' })
      expect(res.merged).toBe(true)
      expect(res.source).toBe('git')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('no detecta una branch sin mergear', async () => {
    const dir = makeRepo()
    try {
      run('git checkout -q -b PROJ-2', dir)
      writeFileSync(join(dir, 'two.txt'), 'two\n')
      run('git add .', dir)
      run('git commit -q -m "feat(PROJ-2): two"', dir)
      run('git checkout -q main', dir)

      const res = await detectMergedInGit('PROJ-2', dir, { baseBranch: 'main' })
      expect(res.merged).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('A-21: no declara merge si el trabajo solo está en main local', async () => {
    const dir = makeRepo()
    const remote = join(tmpdir(), `harness-merge-remote-${Date.now()}`)
    try {
      run(`git init -q --bare "${remote}"`, dir)
      run(`git remote add origin "${remote}"`, dir)
      run('git push -q -u origin main', dir)

      run('git checkout -q -b PROJ-4', dir)
      writeFileSync(join(dir, 'four.txt'), 'four\n')
      run('git add .', dir)
      run('git commit -q -m "feat(PROJ-4): four"', dir)
      run('git checkout -q main', dir)
      run('git merge -q --no-ff PROJ-4 -m "merge PROJ-4"', dir)
      // main local contiene el merge, pero origin/main no.

      const res = await detectMergedInGit('PROJ-4', dir, { baseBranch: 'main' })
      expect(res.merged).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(remote, { recursive: true, force: true })
    }
  })

  test('reconcileClosureState prefiere GitHub sobre git', async () => {
    const dir = makeRepo()
    try {
      const findMergedPR = jest.fn().mockResolvedValue({ number: 42, merged_at: '2026-01-01' })
      const res = await reconcileClosureState('PROJ-9', {}, dir, { findMergedPR, baseBranch: 'main' })
      expect(res.merged).toBe(true)
      expect(res.source).toBe('github')
      expect(res.pr).toBe(42)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('reconcileClosureState cae a git si GitHub no tiene PR', async () => {
    const dir = makeRepo()
    try {
      run('git checkout -q -b PROJ-3', dir)
      writeFileSync(join(dir, 'three.txt'), 'three\n')
      run('git add .', dir)
      run('git commit -q -m "feat(PROJ-3): three"', dir)
      run('git checkout -q main', dir)
      run('git merge -q --no-ff PROJ-3 -m "merge PROJ-3"', dir)

      const findMergedPR = jest.fn().mockResolvedValue(null)
      const res = await reconcileClosureState('PROJ-3', {}, dir, { findMergedPR, baseBranch: 'main' })
      expect(res.merged).toBe(true)
      expect(res.source).toBe('git')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('A-21: ensureOriginBase actualiza origin/base antes de detectar', async () => {
    const dir = makeRepo()
    const remote = join(tmpdir(), `harness-merge-remote-fetch-${Date.now()}`)
    const other = join(tmpdir(), `harness-merge-other-${Date.now()}`)
    try {
      run(`git init -q --bare "${remote}"`, dir)
      run(`git remote add origin "${remote}"`, dir)
      run('git push -q -u origin main', dir)

      run('git checkout -q -b PROJ-5', dir)
      writeFileSync(join(dir, 'five.txt'), 'five\n')
      run('git add .', dir)
      run('git commit -q -m "feat(PROJ-5): five"', dir)
      run('git push -q origin PROJ-5', dir)

      // Segundo clon: mergea el PR y empuja la base. El primer repo queda con
      // origin/main viejo (no vio el merge todavía).
      run(`git clone -q "${remote}" "${other}"`, tmpdir())
      run('git config user.email t@t', other)
      run('git config user.name t', other)
      run('git checkout -q main', other)
      run('git merge -q --no-ff origin/PROJ-5 -m "merge PROJ-5"', other)
      run('git push -q origin main', other)

      const before = await detectMergedInGit('PROJ-5', dir, { baseBranch: 'main' })
      expect(before.merged).toBe(false)

      const fetched = await ensureOriginBase(dir, 'main')
      expect(fetched.fetched).toBe(true)

      const after = await detectMergedInGit('PROJ-5', dir, { baseBranch: 'main' })
      expect(after.merged).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(remote, { recursive: true, force: true })
      rmSync(other, { recursive: true, force: true })
    }
  })

  test('A-21: con origin pero sin origin/base devuelve reason no-origin-ref', async () => {
    const dir = makeRepo()
    const remote = join(tmpdir(), `harness-merge-remote-missing-${Date.now()}`)
    try {
      run(`git init -q --bare "${remote}"`, dir)
      run(`git remote add origin "${remote}"`, dir)
      run('git push -q -u origin main', dir)
      run('git update-ref -d refs/remotes/origin/main', dir)

      const res = await detectMergedInGit('PROJ-6', dir, { baseBranch: 'main' })
      expect(res.merged).toBe(false)
      expect(res.reason).toBe('no-origin-ref')
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(remote, { recursive: true, force: true })
    }
  })

  test('A-21: resolveDetectionBase usa origin/HEAD (develop) sin config', async () => {
    const dir = makeRepo()
    try {
      const head = run('git rev-parse HEAD', dir).trim()
      run(`git update-ref refs/remotes/origin/develop ${head}`, dir)
      run('git symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/develop', dir)
      expect(await resolveDetectionBase(dir)).toBe('develop')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('D-1: branch en el mismo SHA + checkpoint de bookkeeping no es merge', async () => {
    const dir = makeRepo()
    try {
      mkdirSync(join(dir, 'progress', 'PROJ-7'), { recursive: true })
      writeFileSync(join(dir, 'progress', 'PROJ-7', 'state.json'), '{}\n')
      run('git add .', dir)
      run('git commit -q -m "chore(PROJ-7): checkpoint de cierre"', dir)
      run('git checkout -q -b PROJ-7', dir)
      run('git checkout -q main', dir)

      const res = await detectMergedInGit('PROJ-7', dir, { baseBranch: 'main' })
      expect(res.merged).toBe(false)
      expect(res.reason).toBe('branch-not-merged')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('D-1: un commit ajeno que menciona el ticket no es merge', async () => {
    const dir = makeRepo()
    try {
      mkdirSync(join(dir, 'docs'), { recursive: true })
      writeFileSync(join(dir, 'docs', 'new.md'), '# doc\n')
      run('git add .', dir)
      run('git commit -q -m "docs: documento que menciona PROJ-8 en el cuerpo"', dir)

      const res = await detectMergedInGit('PROJ-8', dir, { baseBranch: 'main' })
      expect(res.merged).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('D-1: branch borrada con subject del ticket y progress/<T> sí es merge', async () => {
    const dir = makeRepo()
    try {
      mkdirSync(join(dir, 'progress', 'PROJ-8'), { recursive: true })
      writeFileSync(join(dir, 'progress', 'PROJ-8', 'state.json'), '{}\n')
      run('git add .', dir)
      run('git commit -q -m "PROJ-8: cierre del ticket"', dir)

      const res = await detectMergedInGit('PROJ-8', dir, { baseBranch: 'main' })
      expect(res.merged).toBe(true)
      expect(res.reason).toBe('ticket-progress-commit')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
