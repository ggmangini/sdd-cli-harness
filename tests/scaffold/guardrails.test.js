import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  GIT_DESTRUCTIVE_BASH_PATTERNS,
  opencodeBashPermission,
  claudeDenyRules,
  mergeOpencodeConfig,
  mergeClaudeSettings,
  bashFrontmatterLines,
  ensureProjectGuardrails,
  rawTestDenyPatterns,
} from '../../src/scaffold/guardrails.js'
import { generateAgentWrappers } from '../../src/scaffold/generator.js'
import { getAgentRoles } from '../../src/scaffold/agentRoles.js'
import yaml from 'js-yaml'

function tmp() {
  return mkdtempSync(join(tmpdir(), 'guardrails-test-'))
}

describe('guardrails anti git-destructivo', () => {
  describe('patrones', () => {
    test('cubren reset, clean, checkout --, restore, stash drop, push force y tag', () => {
      const all = GIT_DESTRUCTIVE_BASH_PATTERNS.join(' ')
      for (const k of [
        'git reset', 'git clean', 'git checkout --', 'git restore',
        'git stash drop', 'git push', 'git tag',
      ]) {
        expect(all).toMatch(k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      }
    })

    test('el bump no está prohibido; el tag sigue siendo del CLI', () => {
      expect(GIT_DESTRUCTIVE_BASH_PATTERNS).toContain('git tag*')
      expect(GIT_DESTRUCTIVE_BASH_PATTERNS).not.toContain('npm version*')
      expect(GIT_DESTRUCTIVE_BASH_PATTERNS).not.toContain('poetry version*')
    })

    test('rawTestDenyPatterns deriva del test_command y no bloquea el broker', () => {
    expect(rawTestDenyPatterns('npm test -- --runInBand')).toEqual(['npm test*'])
    expect(rawTestDenyPatterns('npx playwright test')).toEqual(['npx playwright test*'])
    expect(rawTestDenyPatterns('harness qa-validate --affected')).toEqual([])
    expect(rawTestDenyPatterns('')).toEqual([])
  })

  test('claudeDenyRules envuelve en Bash(...)', () => {
      const rules = claudeDenyRules()
      expect(rules.length).toBe(GIT_DESTRUCTIVE_BASH_PATTERNS.length)
      expect(rules[0]).toMatch(/^Bash\(.*\)$/)
      expect(rules).toContain('Bash(git reset*)')
    })

    test('opencodeBashPermission: denies al final, postura preservada', () => {
      const obj = opencodeBashPermission('ask')
      const keys = Object.keys(obj)
      expect(keys[0]).toBe('*')
      expect(obj['*']).toBe('ask')
      expect(keys[keys.length - 1]).toBe(GIT_DESTRUCTIVE_BASH_PATTERNS.at(-1))
      for (const p of GIT_DESTRUCTIVE_BASH_PATTERNS) expect(obj[p]).toBe('deny')
    })

    test('opencodeBashPermission(null): solo denies, sin inventar postura', () => {
      const obj = opencodeBashPermission(null)
      expect(obj).not.toHaveProperty('*')
      for (const p of GIT_DESTRUCTIVE_BASH_PATTERNS) expect(obj[p]).toBe('deny')
    })
  })

  describe('mergeOpencodeConfig', () => {
    test('fresco (null): crea schema + denies sin catch-all', () => {
      const { config, changed } = mergeOpencodeConfig(null)
      expect(changed).toBe(true)
      expect(config.$schema).toMatch(/opencode\.ai/)
      for (const p of GIT_DESTRUCTIVE_BASH_PATTERNS) {
        expect(config.permission.bash[p]).toBe('deny')
      }
    })

    test('preserva claves del usuario y no cambia postura', () => {
      const existing = { permission: { edit: 'deny', bash: 'ask' }, model: 'x/y' }
      const { config, changed } = mergeOpencodeConfig(existing)
      expect(changed).toBe(true)
      expect(config.model).toBe('x/y')
      expect(config.permission.edit).toBe('deny')
      expect(config.permission.bash['*']).toBe('ask')
      expect(config.permission.bash['git reset*']).toBe('deny')
    })

    test('permission string "allow" → objeto equivalente', () => {
      const { config } = mergeOpencodeConfig({ permission: 'allow' })
      expect(config.permission.bash['*']).toBe('allow')
      expect(config.permission.bash['git clean*']).toBe('deny')
    })

    test('denies van después de allows amplios (last-match-wins)', () => {
      const existing = { permission: { bash: { '*': 'ask', 'git *': 'allow' } } }
      const { config } = mergeOpencodeConfig(existing)
      const keys = Object.keys(config.permission.bash)
      expect(config.permission.bash['git *']).toBe('allow')
      expect(keys.indexOf('git reset*')).toBeGreaterThan(keys.indexOf('git *'))
    })

    test('idempotente: segundo merge sin cambios', () => {
      const once = mergeOpencodeConfig({ permission: { bash: { '*': 'ask' } } })
      const twice = mergeOpencodeConfig(once.config)
      expect(twice.changed).toBe(false)
      expect(twice.config).toEqual(once.config)
    })
  })

  describe('mergeClaudeSettings', () => {
    test('fresco (null): crea permissions.deny', () => {
      const { config, changed } = mergeClaudeSettings(null)
      expect(changed).toBe(true)
      expect(config.permissions.deny).toContain('Bash(git reset*)')
    })

    test('preserva allows del usuario y añade denies', () => {
      const existing = { permissions: { allow: ['Bash(npm test)'], deny: ['Read(./.env)'] } }
      const { config } = mergeClaudeSettings(existing)
      expect(config.permissions.allow).toEqual(['Bash(npm test)'])
      expect(config.permissions.deny).toContain('Read(./.env)')
      expect(config.permissions.deny).toContain('Bash(git clean*)')
    })

    test('idempotente', () => {
      const once = mergeClaudeSettings(null)
      const twice = mergeClaudeSettings(once.config)
      expect(twice.changed).toBe(false)
      expect(twice.config).toEqual(once.config)
    })
  })

  describe('bashFrontmatterLines', () => {
    test('ask → objeto granular con denies', () => {
      const lines = bashFrontmatterLines('ask')
      expect(lines[0]).toBe('  bash:')
      expect(lines).toContain('    "*": ask')
      expect(lines).toContain('    "git reset*": deny')
    })

    test('deny → string intacto', () => {
      expect(bashFrontmatterLines('deny')).toEqual(['  bash: deny'])
    })
  })

  describe('ensureProjectGuardrails (disco)', () => {
    test('crea ambos archivos en proyecto fresco', async () => {
      const dir = tmp()
      try {
        const res = await ensureProjectGuardrails(dir)
        expect(res.opencode.status).toBe('created')
        expect(res.claude.status).toBe('created')
        const oc = JSON.parse(readFileSync(join(dir, 'opencode.json'), 'utf8'))
        expect(oc.permission.bash['git reset*']).toBe('deny')
        const cs = JSON.parse(readFileSync(join(dir, '.claude', 'settings.json'), 'utf8'))
        expect(cs.permissions.deny).toContain('Bash(git reset*)')
      } finally { rmSync(dir, { recursive: true, force: true }) }
    })

    test('no toca claves del usuario y es idempotente', async () => {
      const dir = tmp()
      try {
        writeFileSync(join(dir, 'opencode.json'), JSON.stringify({ permission: { edit: 'deny' } }))
        const first = await ensureProjectGuardrails(dir)
        expect(first.opencode.status).toBe('merged')
        const after = readFileSync(join(dir, 'opencode.json'), 'utf8')
        expect(JSON.parse(after).permission.edit).toBe('deny')
        const second = await ensureProjectGuardrails(dir)
        expect(second.opencode.status).toBe('ok')
        expect(readFileSync(join(dir, 'opencode.json'), 'utf8')).toBe(after)
      } finally { rmSync(dir, { recursive: true, force: true }) }
    })

    test('JSON inválido: backup + skip sin sobrescribir', async () => {
      const dir = tmp()
      try {
        writeFileSync(join(dir, 'opencode.json'), '{ roto,,,')
        const res = await ensureProjectGuardrails(dir)
        expect(res.opencode.status).toBe('skipped-invalid')
        expect(readFileSync(join(dir, 'opencode.json'), 'utf8')).toBe('{ roto,,,')
      } finally { rmSync(dir, { recursive: true, force: true }) }
    })
  })

  describe('generateAgentWrappers con denies', () => {
    test('programador: conserva ask + denies; arquitecto: deny intacto', async () => {
      const dir = tmp()
      try {
        await generateAgentWrappers(dir, getAgentRoles(), true)
        const prog = readFileSync(join(dir, '.opencode', 'agents', 'programador.md'), 'utf8')
        expect(prog.includes('"*": ask')).toBe(true)
        expect(prog.includes('"git reset*": deny')).toBe(true)
        expect(prog.includes('"git clean*": deny')).toBe(true)
        const arq = readFileSync(join(dir, '.opencode', 'agents', 'arquitecto.md'), 'utf8')
        expect(arq).toMatch(/"\*": deny/)
        expect(arq).toContain('"harness core-template*": allow')
        expect(arq).toContain('"harness mcp list*": allow')
        expect(arq).toContain('"harness mcp tools*": allow')
        expect(arq).toContain('"harness mcp call*": allow')
        expect(arq).not.toContain('"harness mcp exec*"')
      } finally { rmSync(dir, { recursive: true, force: true }) }
    })

    test('placeholder de ticket genera wildcard, no doble slash', () => {
      const patterns = rawTestDenyPatterns('npx playwright test progress/${TICKET}/playwright')
      expect(patterns).toEqual(['npx playwright test progress/*/playwright*'])
      expect(patterns[0]).not.toContain('//')
      expect(bashFrontmatterLines('ask', patterns)).toContain('    "npx playwright test progress/*/playwright*": deny')
    })

    test('no rompe el // de un protocolo', () => {
      expect(rawTestDenyPatterns('curl http://localhost:3000/health')[0]).toContain('http://')
    })

    test('wrapper V2 emite permissions y question solo para leader', async () => {
      const dir = tmp()
      try {
        await generateAgentWrappers(dir, getAgentRoles(), true)
        const qa = readFileSync(join(dir, '.opencode', 'agents', 'qa.md'), 'utf8')
        expect(qa).toContain('permissions:')
        expect(qa).toMatch(/- action: question\n\s+resource: "\*"\n\s+effect: deny/)
        const leader = readFileSync(join(dir, '.opencode', 'agents', 'leader.md'), 'utf8')
        expect(leader).toMatch(/- action: question\n\s+resource: "\*"\n\s+effect: allow/)
      } finally { rmSync(dir, { recursive: true, force: true }) }
    })

    test('wrapper QA con test_command \${TICKET} no contiene doble slash', async () => {
      const dir = tmp()
      try {
        writeFileSync(join(dir, 'harness.config.json'), JSON.stringify({
          project: { name: 'demo', jira_project: 'DEMO' },
          qa: { runner: { command: 'npx playwright test progress/\${TICKET}/playwright' } },
        }))
        await generateAgentWrappers(dir, getAgentRoles(), true)
        const qa = readFileSync(join(dir, '.opencode', 'agents', 'qa.md'), 'utf8')
        expect(qa).toContain('npx playwright test progress/*/playwright*')
        expect(qa).not.toContain('progress//playwright')
      } finally { rmSync(dir, { recursive: true, force: true }) }
    })

    test('frontmatter YAML es válido con comandos entre comillas y solo incluye matrices activas', async () => {
      const dir = tmp()
      try {
        mkdirSync(join(dir, 'progress', 'ACTIVE-1'), { recursive: true })
        mkdirSync(join(dir, 'progress', 'OLD-1'), { recursive: true })
        writeFileSync(join(dir, 'harness.config.json'), JSON.stringify({
          project: { name: 'demo', jira_project: 'DEMO' },
          qa: { runner: { command: 'npx playwright test progress/${TICKET}/playwright' } },
        }))
        writeFileSync(join(dir, 'feature_list.json'), JSON.stringify([
          { id: 'ACTIVE-1', jira_id: 'ACTIVE-1', status: 'in_progress' },
          { id: 'OLD-1', jira_id: 'OLD-1', status: 'done' },
        ]))
        writeFileSync(join(dir, 'progress', 'ACTIVE-1', 'qa_matrix.json'), JSON.stringify({
          automated_tests: [{ name: 'AT-1', check: `node -e "console.log('ACTIVE_CHECK')"` }],
        }))
        writeFileSync(join(dir, 'progress', 'OLD-1', 'qa_matrix.json'), JSON.stringify({
          automated_tests: [{ name: 'AT-OLD', check: `node -e "console.log('HISTORICAL_CHECK')"` }],
        }))
        await generateAgentWrappers(dir, getAgentRoles(), true)
        for (const role of ['leader', 'programador', 'qa', 'reviewer']) {
          const raw = readFileSync(join(dir, '.opencode', 'agents', `${role}.md`), 'utf8')
          const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/)
          expect(match).not.toBeNull()
          const doc = yaml.load(match[1])
          expect(Array.isArray(doc.permissions)).toBe(true)
          expect(raw).toContain('ACTIVE_CHECK')
          expect(raw).not.toContain('HISTORICAL_CHECK')
          expect(raw.length).toBeLessThan(100000)
        }
      } finally { rmSync(dir, { recursive: true, force: true }) }
    })
  })
})
