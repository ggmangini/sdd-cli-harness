import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import simpleGit from 'simple-git'
import { baseCommand } from '../../src/commands/base.js'

async function initRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'harness-base-'))
  const git = simpleGit(dir)
  await git.init(['-b', 'main'])
  await git.addConfig('user.email', 'test@example.com')
  await git.addConfig('user.name', 'Test')
  writeFileSync(join(dir, 'package.json'), '{"name":"x"}\n')
  writeFileSync(join(dir, 'README.md'), 'v1\n')
  await git.add(['package.json', 'README.md'])
  await git.commit('init')
  return { dir, git }
}

describe('harness base commit (cambios de proyecto genéricos)', () => {
  test('commitea solo los paths explícitos en la base y no arrastra el resto', async () => {
    const { dir, git } = await initRepo()
    const prev = process.cwd()
    try {
      writeFileSync(join(dir, 'package.json'), '{"name":"x","dependencies":{"a":"1"}}\n')
      writeFileSync(join(dir, 'README.md'), 'v2\n')
      process.chdir(dir)
      const logs = []
      const origLog = console.log
      console.log = (...args) => logs.push(args.join(' '))
      try {
        await baseCommand('commit', ['package.json'], { message: 'chore(project): deps' })
      } finally {
        console.log = origLog
      }
      expect(process.exitCode || 0).toBe(0)
      const files = await git.raw(['show', '--name-only', '--pretty=format:', 'HEAD'])
      expect(files).toContain('package.json')
      expect(files).not.toContain('README.md')
      const status = await git.status()
      expect(status.files.map(f => f.path)).toEqual(['README.md'])
    } finally {
      process.chdir(prev)
      process.exitCode = 0
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('rechaza ejecutarse fuera de la rama base', async () => {
    const { dir, git } = await initRepo()
    const prev = process.cwd()
    try {
      await git.checkoutLocalBranch('feature-x')
      writeFileSync(join(dir, 'package.json'), '{"name":"y"}\n')
      process.chdir(dir)
      const origLog = console.log
      const logs = []
      console.log = (...args) => logs.push(args.join(' '))
      try {
        process.exitCode = 0
        await baseCommand('commit', ['package.json'], {})
      } finally {
        console.log = origLog
      }
      expect(process.exitCode).toBe(1)
      expect(logs.join('\n')).toContain('rama base')
    } finally {
      process.chdir(prev)
      process.exitCode = 0
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('CLI base commit por bin/harness.js commitea solo los paths indicados', async () => {
    const { dir, git } = await initRepo()
    const { spawnSync } = await import('child_process')
    try {
      writeFileSync(join(dir, 'package.json'), '{"name":"x","version":"1.0.1"}\n')
      writeFileSync(join(dir, 'README.md'), 'cambio ajeno\n')
      const bin = join(process.cwd(), 'bin', 'harness.js')
      const res = spawnSync(process.execPath, [bin, 'base', 'commit', 'package.json', '--message', 'chore: cli'], {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, HARNESS_NO_SPAWN: '1' },
      })
      expect(res.status).toBe(0)
      const files = await git.raw(['show', '--name-only', '--pretty=format:', 'HEAD'])
      expect(files).toContain('package.json')
      expect(files).not.toContain('README.md')
      expect((await git.status()).files.map(f => f.path)).toEqual(['README.md'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
