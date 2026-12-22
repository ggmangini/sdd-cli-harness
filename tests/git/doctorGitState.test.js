import { execSync } from 'child_process'
import { jest } from '@jest/globals'
import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  scanGitState,
  gitStateProblems,
  repairGitState,
} from '../../src/git/doctor.js'

jest.setTimeout(30000)

const run = (cmd, cwd) => execSync(cmd, { cwd, stdio: ['pipe', 'pipe', 'pipe'], encoding: 'utf8' })
const setCfg = (cwd) => {
  run('git config user.email t@t', cwd)
  run('git config user.name t', cwd)
}

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'harness-git-doctor-'))
  run('git init -q', dir)
  setCfg(dir)
  run('git checkout -q -b main', dir)
  writeFileSync(join(dir, 'README.md'), '# base\n')
  run('git add .', dir)
  run('git commit -q -m init', dir)
  return dir
}

describe('doctor git state', () => {
  test('detecta un merge en curso y archivos UU', async () => {
    const dir = makeRepo()
    try {
      run('git checkout -q -b feature', dir)
      writeFileSync(join(dir, 'README.md'), 'feature\n')
      run('git commit -q -am feature', dir)
      run('git checkout -q main', dir)
      writeFileSync(join(dir, 'README.md'), 'main\n')
      run('git commit -q -am main', dir)
      try { run('git merge feature', dir) } catch { /* conflicto esperado */ }

      const state = await scanGitState(dir)
      expect(state.isRepo).toBe(true)
      expect(state.mergeInProgress).toBe(true)
      expect(state.unmerged).toContain('README.md')
      const problems = gitStateProblems(state)
      expect(problems.some(p => p.key === 'unmerged' && p.repairable === false)).toBe(true)
      expect(problems.some(p => p.key === 'merge' && p.repairable === false)).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('repairGitState fusiona estado auto-mergeable y deja el código a mano', async () => {
    const dir = makeRepo()
    try {
      writeFileSync(join(dir, 'feature_list.json'), JSON.stringify([{ jira_id: 'P-1' }], null, 2))
      run('git add feature_list.json', dir)
      run('git commit -q -m state', dir)

      run('git checkout -q -b feature', dir)
      writeFileSync(join(dir, 'feature_list.json'), JSON.stringify([{ jira_id: 'P-1' }, { jira_id: 'P-2' }], null, 2))
      writeFileSync(join(dir, 'README.md'), 'feature\n')
      run('git commit -q -am feature', dir)

      run('git checkout -q main', dir)
      writeFileSync(join(dir, 'feature_list.json'), JSON.stringify([{ jira_id: 'P-1' }, { jira_id: 'P-3' }], null, 2))
      writeFileSync(join(dir, 'README.md'), 'main\n')
      run('git commit -q -am main', dir)
      try { run('git merge feature', dir) } catch { /* conflicto esperado */ }

      const repaired = await repairGitState(dir)
      expect(repaired.resolved).toContain('feature_list.json')
      expect(repaired.manual).toContain('README.md')

      const after = await scanGitState(dir)
      expect(after.unmerged).toContain('README.md')
      expect(after.unmerged).not.toContain('feature_list.json')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
