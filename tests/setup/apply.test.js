import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { execFileSync } from 'child_process'
import simpleGit from 'simple-git'
import { collectSetupFacts } from '../../src/setup/observations.js'
import { buildProposal } from '../../src/setup/proposal.js'
import { applySetupPlan } from '../../src/setup/apply.js'

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'harness-setup-apply-'))
  mkdirSync(join(dir, 'src'), { recursive: true })
  writeFileSync(join(dir, 'src', 'a.js'), 'export const a = 1\n')
  writeFileSync(join(dir, 'README.md'), '# fixture\n')
  writeFileSync(join(dir, 'package.json'), '{"name":"fixture"}\n')
  writeFileSync(join(dir, 'harness.config.json'), JSON.stringify({
    project: { jira_project: 'FIX', base_branch: 'main', branch_source: 'local' },
    jira: {},
  }, null, 2) + '\n')
  writeFileSync(join(dir, 'mcp.config.json'), JSON.stringify({
    jira: { base_url: 'https://acme.atlassian.net', email: 'dev@acme.com', token: 'secret' },
  }, null, 2) + '\n')
  git(dir, ['init', '-b', 'main'])
  git(dir, ['config', 'user.email', 'test@example.com'])
  git(dir, ['config', 'user.name', 'test'])
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-m', 'init'])
  return dir
}

describe('setup apply', () => {
  test('aplica frontera, ignora mcp y tooling, y es idempotente', async () => {
    const dir = makeRepo()
    try {
      const config = JSON.parse(readFileSync(join(dir, 'harness.config.json'), 'utf8'))
      const facts = await collectSetupFacts(dir)
      const plan = buildProposal(facts, { config })

      const first = await applySetupPlan(dir, plan, config)
      expect(first.removedFromIndex).toContain('mcp.config.json')

      const applied = JSON.parse(readFileSync(join(dir, 'harness.config.json'), 'utf8'))
      expect(applied.project.source_paths.join(' ')).toContain('src/')
      expect(applied.project.default_branch).toBeUndefined()

      const ignore = readFileSync(join(dir, '.gitignore'), 'utf8')
      expect(ignore).toMatch(/^\.harness\/$/m)
      expect(ignore).toMatch(/^\.harness\/tooling\.json$/m)
      expect(ignore).toMatch(/^mcp\.config\.json$/m)

      const tracked = git(dir, ['ls-files']).split('\n').map(s => s.trim())
      expect(tracked).not.toContain('mcp.config.json')

      // Segunda corrida sobre el mismo estado: no falla ni duplica.
      const secondFacts = await collectSetupFacts(dir)
      const secondPlan = buildProposal(secondFacts, { config: applied })
      await expect(applySetupPlan(dir, secondPlan, applied)).resolves.toBeTruthy()
      const ignore2 = readFileSync(join(dir, '.gitignore'), 'utf8')
      expect(ignore2.split('\n').filter(l => l === '.harness/').length).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('git rm --cached no borra el archivo del working tree', async () => {
    const dir = makeRepo()
    try {
      const config = JSON.parse(readFileSync(join(dir, 'harness.config.json'), 'utf8'))
      const facts = await collectSetupFacts(dir)
      const plan = buildProposal(facts, { config })
      await applySetupPlan(dir, plan, config)
      const repo = simpleGit(dir)
      expect(await repo.checkIsRepo()).toBe(true)
      // mcp sigue existiendo aunque salió del índice.
      expect(() => readFileSync(join(dir, 'mcp.config.json'), 'utf8')).not.toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
