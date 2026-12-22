import { mergeFeatureLists, mergeHistories, mergeCheckpoints, isAutoResolvable, isTicketOwned, isScaffolding, mergeArchitecture, unionLines, detectStateConflicts } from '../../src/git/recover.js'

describe('recover resolvers', () => {
  describe('isAutoResolvable', () => {
    test('estado CLI sí, código no', () => {
      expect(isAutoResolvable('feature_list.json')).toBe(true)
      expect(isAutoResolvable('progress/history.md')).toBe(true)
      expect(isAutoResolvable('CHECKPOINTS.md')).toBe(true)
      expect(isAutoResolvable('docs/architecture.md')).toBe(false)
      expect(isAutoResolvable('src/auth.ts')).toBe(false)
      expect(isAutoResolvable('specs/PROJ-1/requirements.md')).toBe(false)
    })
  })

  describe('detectStateConflicts', () => {
    const e = (id, status, sync, bug = null) => ({ jira_id: id, status, last_synced: sync, jira_bug_id: bug, blocked_reason: null })
    test('branch más nueva que main en otro ticket → conflicto', () => {
      const ours = [e('X', 'in_progress', '2026-09-08')]
      const theirs = [e('X', 'pending', '2026-09-01')]
      const c = detectStateConflicts(ours, theirs, 'T')
      expect(c.map(x => x.jira_id)).toEqual(['X'])
    })
    test('main más nuevo → silencio (manda main)', () => {
      const ours = [e('X', 'in_progress', '2026-09-01')]
      const theirs = [e('X', 'pending', '2026-09-08')]
      expect(detectStateConflicts(ours, theirs, 'T')).toEqual([])
    })
    test('bloqueo de por medio → conflicto aunque main sea más nuevo', () => {
      const ours = [e('X', 'blocked', '2026-09-01', 'B-1')]
      const theirs = [e('X', 'in_progress', '2026-09-08')]
      expect(detectStateConflicts(ours, theirs, 'T').map(x => x.jira_id)).toEqual(['X'])
    })
    test('iguales y ticket en curso se omiten', () => {
      const ours = [e('X', 'pending', null), e('T', 'in_progress', null)]
      const theirs = [e('X', 'pending', null), e('T', 'pending', null)]
      expect(detectStateConflicts(ours, theirs, 'T')).toEqual([])
    })
  })

  describe('mergeFeatureLists', () => {
    const ours = [
      { jira_id: 'PROJ-1', status: 'pending', test_cases: [] },
      { jira_id: 'PROJ-55', status: 'in_progress', impl_done: true, review_done: true, discovery_done: true, test_cases: ['PROJ-227'], last_synced: null },
    ]
    const theirs = [
      { jira_id: 'PROJ-1', status: 'pending', test_cases: [] },
      { jira_id: 'PROJ-54', status: 'done', test_cases: ['PROJ-100'] },
      { jira_id: 'PROJ-55', status: 'pending', impl_done: false, review_done: false, discovery_done: false, test_cases: [], last_synced: '2026-09-01' },
    ]

    test('ticket en curso manda la branch, demás manda main, TCs se unen', () => {
      const merged = mergeFeatureLists(ours, theirs, 'PROJ-55')
      const ids = merged.map(f => f.jira_id)
      expect(ids.sort()).toEqual(['PROJ-1', 'PROJ-54', 'PROJ-55'])
      const t55 = merged.find(f => f.jira_id === 'PROJ-55')
      expect(t55.status).toBe('in_progress')
      expect(t55.impl_done).toBe(true)
      expect(t55.test_cases).toEqual(['PROJ-227'])
      // La entrada de main para otro ticket se conserva intacta
      expect(merged.find(f => f.jira_id === 'PROJ-54').status).toBe('done')
    })

    test('entradas solo de un lado se conservan', () => {
      const merged = mergeFeatureLists(
        [{ jira_id: 'A', status: 'pending', test_cases: [] }],
        [{ jira_id: 'B', status: 'done', test_cases: [] }],
        'A'
      )
      expect(merged.map(f => f.jira_id).sort()).toEqual(['A', 'B'])
    })
  })

  describe('mergeHistories', () => {
    test('une sin duplicar, main primero', () => {
      const theirs = '---\n**t1**\n\nline-main\n'
      const ours = '---\n**t1**\n\nline-main\n---\n**t2**\n\nline-branch\n'
      const merged = mergeHistories(ours, theirs)
      expect(merged).toContain('line-main')
      expect(merged).toContain('line-branch')
      expect(merged.indexOf('line-main')).toBeLessThan(merged.indexOf('line-branch'))
      expect(merged.split('line-main').length - 1).toBe(1)
    })
  })

  describe('mergeCheckpoints', () => {
    const row = (g, d, u) => `| ${g} | harness approve ${g.toLowerCase()} | ${d} | ${u} |`
    test('por gate gana la fecha mayor', () => {
      const theirs = `# C\n\n| Gate | Command | Date | By |\n|---|---|---|---|\n${row('Docs', '2026-09-04', 'a')}\n`
      const ours = `# C\n\n| Gate | Command | Date | By |\n|---|---|---|---|\n${row('Docs', '2026-09-08', 'b')}\n`
      const merged = mergeCheckpoints(ours, theirs)
      expect(merged).toContain('2026-09-08')
      expect(merged).not.toContain('2026-09-04')
    })
  })

  describe('isTicketOwned', () => {
    test('layout carpeta: todo progress/<T>/ es del ticket (current/history/test-results no)', () => {
      const t = 'PROJ-55'
      expect(isTicketOwned('progress/PROJ-55/specs/design.md', t)).toBe(true)
      expect(isTicketOwned('progress/PROJ-55/impl.json', t)).toBe(true)
      expect(isTicketOwned('progress/PROJ-55/fails/TC-1.md', t)).toBe(true)
      expect(isTicketOwned('progress/PROJ-55/playwright/matrix.spec.ts', t)).toBe(true)
      expect(isTicketOwned('progress/PROJ-54/impl.json', t)).toBe(false)
      expect(isTicketOwned('progress/current.md', t)).toBe(false)
      expect(isTicketOwned('progress/history.md', t)).toBe(false)
    })
    test('legado plano se conserva para transición', () => {
      const t = 'PROJ-55'
      expect(isTicketOwned('specs/PROJ-55/design.md', t)).toBe(true)
      expect(isTicketOwned('progress/impl_PROJ-55.json', t)).toBe(true)
      expect(isTicketOwned('progress/qa_matrix_PROJ-55.md', t)).toBe(true)
      expect(isTicketOwned('progress/playwright_PROJ-55/matrix.spec.ts', t)).toBe(true)
      expect(isTicketOwned('progress/current.md', t)).toBe(false)
    })
    test('otro ticket o código no son propiedad', () => {
      expect(isTicketOwned('specs/PROJ-54/design.md', 'PROJ-55')).toBe(false)
      expect(isTicketOwned('progress/impl_PROJ-54.json', 'PROJ-55')).toBe(false)
      expect(isTicketOwned('src/auth.ts', 'PROJ-55')).toBe(false)
      expect(isTicketOwned('docs/architecture.md', 'PROJ-55')).toBe(false)
      expect(isTicketOwned('progress/history.md', 'PROJ-55')).toBe(false)
    })
  })

  describe('isScaffolding', () => {
    test('generados van a main', () => {
      expect(isScaffolding('.claude/commands/harness-docs.md')).toBe(true)
      expect(isScaffolding('.harness/agents/prompts/qa.md')).toBe(true)
      expect(isScaffolding('.opencode/agents/reviewer.md')).toBe(true)
      expect(isScaffolding('CLAUDE.md')).toBe(true)
    })
    test('código no es scaffolding', () => {
      expect(isScaffolding('src/auth.ts')).toBe(false)
      expect(isScaffolding('specs/PROJ-55/design.md')).toBe(false)
    })
  })

  describe('mergeArchitecture', () => {
    const doc = (secs) => ['# Architecture', '', ...secs.flatMap(([h, b]) => [`## ${h}`, '', b, ''])].join('\n')
    test('secciones distintas en cada lado se unen', () => {
      const base = doc([['Auth', 'base-auth']])
      const ours = doc([['Auth', 'base-auth'], ['Backup', 'backup-55']])
      const theirs = doc([['Auth', 'base-auth'], ['IP', 'ip-54']])
      const merged = mergeArchitecture(base, ours, theirs)
      expect(merged).toContain('backup-55')
      expect(merged).toContain('ip-54')
      expect(merged).toContain('base-auth')
    })
    test('misma sección tocada distinto en ambos lados → null (manual)', () => {
      const base = doc([['Auth', 'base-auth']])
      const ours = doc([['Auth', 'ours-auth']])
      const theirs = doc([['Auth', 'theirs-auth']])
      expect(mergeArchitecture(base, ours, theirs)).toBeNull()
    })
    test('cambio en un solo lado se toma', () => {
      const base = doc([['Auth', 'base-auth']])
      const ours = doc([['Auth', 'ours-auth']])
      expect(mergeArchitecture(base, ours, base)).toContain('ours-auth')
    })
    test('misma sección en ambos lados → null (lo resuelve unionLines)', () => {
      const base = doc([['Auth', 'base-auth']])
      const ours = doc([['Auth', 'ours-auth']])
      const theirs = doc([['Auth', 'theirs-auth']])
      expect(mergeArchitecture(base, ours, theirs)).toBeNull()
      const unioned = unionLines(ours, theirs)
      expect(unioned).toContain('ours-auth')
      expect(unioned).toContain('theirs-auth')
    })
  })
})
