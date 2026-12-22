import { execSync } from 'child_process'
import { jest } from '@jest/globals'
import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import simpleGit from 'simple-git'
import { verifyExistingTag } from '../../src/release/tag.js'

jest.setTimeout(30000)

const run = (cmd, cwd) => execSync(cmd, { cwd, stdio: ['pipe', 'pipe', 'pipe'], encoding: 'utf8' })

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'harness-tag-'))
  run('git init -q', dir)
  run('git config user.email t@t', dir)
  run('git config user.name t', dir)
  run('git checkout -q -b main', dir)
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0' }, null, 2))
  run('git add .', dir)
  run('git commit -q -m init', dir)
  return dir
}

describe('verifyExistingTag (A-19)', () => {
  test('acepta un tag que apunta al commit del bump', async () => {
    const dir = makeRepo()
    try {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.1' }, null, 2))
      run('git add package.json', dir)
      run('git commit -q -m "chore(PROJ-1): bump v1.0.1"', dir)
      const sha = run('git rev-parse HEAD', dir).trim()
      run('git tag -a v1.0.1 HEAD -m "PROJ-1: test"', dir)

      const git = simpleGit(dir)
      expect(await verifyExistingTag({ git, tag: 'v1.0.1' })).toBe(sha)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('acepta un commit manual "bump 1.0.1" sin la v', async () => {
    const dir = makeRepo()
    try {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.1' }, null, 2))
      run('git add package.json', dir)
      run('git commit -q -m "chore(PROJ-1): bump 1.0.1"', dir)
      const sha = run('git rev-parse HEAD', dir).trim()
      run('git tag -a v1.0.1 HEAD -m "PROJ-1: test"', dir)

      const git = simpleGit(dir)
      expect(await verifyExistingTag({ git, tag: 'v1.0.1' })).toBe(sha)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('rechaza un tag que apunta a la base (bug histórico)', async () => {
    const dir = makeRepo()
    try {
      const base = run('git rev-parse HEAD', dir).trim()
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.1' }, null, 2))
      run('git add package.json', dir)
      run('git commit -q -m "chore(PROJ-1): bump v1.0.1"', dir)
      // El tag apunta al commit base, no al bump.
      run(`git tag -a v1.0.1 ${base} -m "PROJ-1: tag viejo"`, dir)

      const git = simpleGit(dir)
      await expect(verifyExistingTag({ git, tag: 'v1.0.1' })).rejects.toThrow(/no al commit del bump/)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('falla si el tag registrado no existe localmente ni en origin', async () => {
    const dir = makeRepo()
    try {
      const git = simpleGit(dir)
      await expect(verifyExistingTag({ git, tag: 'v9.9.9' })).rejects.toThrow(/no existe localmente/)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
