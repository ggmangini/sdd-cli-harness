import { execSync } from 'child_process'
import { jest } from '@jest/globals'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { popStashWithAutoResolve } from '../../src/git/branches.js'

jest.setTimeout(30000)

const run = (cmd, cwd) => execSync(cmd, { cwd, stdio: ['pipe', 'pipe', 'pipe'], encoding: 'utf8' })

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'harness-stash-applied-'))
  run('git init -q', dir)
  run('git config user.email t@t', dir)
  run('git config user.name t', dir)
  mkdirSync(join(dir, 'docs'), { recursive: true })
  writeFileSync(join(dir, 'docs', 'a.md'), 'base\n')
  run('git add .', dir)
  run('git commit -q -m init', dir)
  return dir
}

function stashWork(dir) {
  writeFileSync(join(dir, 'docs', 'a.md'), 'stashed\n')
  writeFileSync(join(dir, 'docs', 'new.md'), 'stashed-new\n')
  run('git stash push -u -m "harness-auto-stash:test"', dir)
}

describe('pop de stash con verificación por contenido', () => {
  test('tracked aplicado + untracked distinto → partial con el path que falta', async () => {
    const dir = makeRepo()
    try {
      stashWork(dir)
      writeFileSync(join(dir, 'docs', 'new.md'), 'base-new\n')

      const res = await popStashWithAutoResolve(dir, { match: 'harness-auto-stash:test' })
      expect(res.ok).toBe(false)
      expect(res.status).toBe('partial')
      expect(res.needsManual).toContain('docs/new.md')
      expect(readFileSync(join(dir, 'docs', 'a.md'), 'utf8')).toContain('stashed')
      expect(run('git stash list', dir)).toContain('harness-auto-stash:test')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('todo el contenido está aplicado → ok y stash dropeado', async () => {
    const dir = makeRepo()
    try {
      stashWork(dir)
      writeFileSync(join(dir, 'docs', 'new.md'), 'stashed-new\n')

      const res = await popStashWithAutoResolve(dir, { match: 'harness-auto-stash:test' })
      expect(res.ok).toBe(true)
      expect(readFileSync(join(dir, 'docs', 'a.md'), 'utf8')).toContain('stashed')
      expect(run('git stash list', dir).trim()).toBe('')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
