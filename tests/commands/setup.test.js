import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  buildSetupPlan,
  setupDrift,
  applyStrictFlags,
} from '../../src/commands/setup.js'

function facts(overrides = {}) {
  return {
    isRepo: true,
    tracked: [
      'src/a.js',
      'db/001.sql',
      'package.json',
      'package-lock.json',
      'harness.config.json',
      'opencode.json',
      'feature_list.json',
      'node_modules/x/index.js',
      '.harness/agents/prompts/qa.md',
      'README.md',
    ],
    trackedIgnored: ['node_modules/x/index.js'],
    ignoredStatus: [],
    gitignore: 'node_modules/\n',
    roots: [
      { root: 'src/', count: 1, sample: ['src/a.js'] },
      { root: 'db/', count: 1, sample: ['db/001.sql'] },
      { root: '.', count: 5, sample: ['README.md'] },
      { root: 'node_modules/', count: 1, sample: ['node_modules/x/index.js'] },
      { root: '.harness/', count: 1, sample: ['.harness/agents/prompts/qa.md'] },
    ],
    presentFiles: [
      'src/a.js',
      'db/001.sql',
      'package.json',
      'package-lock.json',
      'harness.config.json',
      'opencode.json',
      'feature_list.json',
      'node_modules/x/index.js',
      '.harness/agents/prompts/qa.md',
      'README.md',
    ],
    dirtyFiles: [],
    lockfiles: ['package-lock.json'],
    manifests: ['package.json', 'harness.config.json'],
    remoteDefaultBranch: 'main',
    hasLocalConfig: false,
    ...overrides,
  }
}

describe('harness setup plan', () => {
  test('detecta source roots y saca non-source del índice', () => {
    const plan = buildSetupPlan(facts(), { config: { project: {} } })
    expect(plan.source_paths).toContain('src/')
    expect(plan.source_paths).toContain('db/')
    expect(plan.source_paths).toContain('README.md')
    expect(plan.source_paths).not.toContain('.')
    expect(plan.source_paths).not.toContain('node_modules/')
    expect(plan.source_paths).not.toContain('.harness/')
    expect(plan.source_exceptions).toContain('package-lock.json')
    expect(plan.git_rm_cached).toContain('feature_list.json')
    expect(plan.git_rm_cached).toContain('node_modules/x/index.js')
    expect(plan.git_rm_cached).toContain('.harness/agents/prompts/qa.md')
    expect(plan.git_rm_cached).not.toContain('src/a.js')
    expect(plan.git_rm_cached).not.toContain('harness.config.json')
    expect(plan.git_rm_cached).not.toContain('package.json')
    expect(plan.gitignore_additions).toContain('feature_list.json')
    expect(plan.gitignore_additions).toContain('harness.config.local.json')
  })

  test('usa source_paths explícitos del proyecto y suma clasificación del LLM', () => {
    const plan = buildSetupPlan(facts(), {
      config: { project: { source_paths: ['app/'] } },
      classification: {
        source_paths: ['packages/'],
        non_source_paths: ['vendor/'],
        files: { 'generated/schema.ts': 'generated', 'scripts/seed.ts': 'source' },
      },
    })
    expect(plan.source_paths).toContain('app/')
    expect(plan.source_paths).toContain('packages/')
    expect(plan.source_paths).toContain('scripts/seed.ts')
    expect(plan.non_source_paths).toContain('vendor/')
    expect(plan.non_source_paths).toContain('generated/schema.ts')
  })

  test('setupDrift detecta config sin frontera y entradas faltantes', () => {
    const f = facts()
    const plan = buildSetupPlan(f, { config: { project: {} } })
    const drift = setupDrift(f, plan, { project: {} })
    expect(drift.join(' ')).toContain('source_paths')
    expect(drift.join(' ')).toContain('.gitignore')
    expect(drift.join(' ')).toContain('non-source')
  })

  test('A-07: una ruta no está a la vez en non_source y source_exceptions', () => {
    const plan = buildSetupPlan(facts(), {
      config: { project: { non_source_paths: ['opencode.json'] } },
    })
    expect(plan.source_exceptions).toContain('opencode.json')
    expect(plan.non_source_paths).not.toContain('opencode.json')
  })

  test('A-08: source_exceptions solo conserva rutas presentes', () => {
    const f = facts()
    const plan = buildSetupPlan(f, {
      config: { project: { source_exceptions: ['package-lock.json', 'archivo-borrado.json'] } },
    })
    expect(plan.source_exceptions).toContain('package-lock.json')
    expect(plan.source_exceptions).not.toContain('archivo-borrado.json')
  })

  test('A-02/A-03: una base declarada no se pisa; el conflicto con origin/HEAD requiere decisión', () => {
    const f = facts({ remoteDefaultBranch: 'main' })
    const plan = buildSetupPlan(f, {
      config: { project: { base_branch: 'master', default_branch: 'master' } },
    })
    // La observación no sobrescribe una decisión existente.
    expect(plan.base_branch).toBe('master')
    expect(plan.conflicts).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'project.base_branch', declared: 'master', observed: 'main' }),
    ]))
    expect(plan.pending_decisions).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'project.base_branch', required: true }),
    ]))
    const drift = setupDrift(f, plan, {
      project: { base_branch: 'master', default_branch: 'master' },
    })
    expect(drift.join(' ')).toContain('origin/HEAD="main"')
    expect(drift.join(' ')).toContain('requiere decisión')
    expect(drift.join(' ')).toContain('default_branch es legado')
  })

  test('adopta origin/HEAD cuando base_branch está vacío', () => {
    const plan = buildSetupPlan(facts({ remoteDefaultBranch: 'main' }), { config: { project: {} } })
    expect(plan.base_branch).toBe('main')
    expect(plan.conflicts).toEqual([])
    expect(plan.adoptions).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'project.base_branch', value: 'main' }),
    ]))
  })

  test('una decisión aceptada resuelve el conflicto sin tocar el remoto', () => {
    const plan = buildSetupPlan(facts({ remoteDefaultBranch: 'main' }), {
      config: { project: { base_branch: 'master', branch_source: 'local' } },
      decisions: {
        'project.base_branch': { value: 'main', accepted: true },
      },
    })
    expect(plan.base_branch).toBe('main')
    expect(plan.conflicts).toEqual([])
    expect(plan.pending_decisions).toEqual([])
  })

  test('source_paths explícito no absorbe roots nuevos sin decisión', () => {
    const plan = buildSetupPlan(facts(), {
      config: { project: { source_paths: ['src/'] } },
    })
    expect(plan.source_paths).toEqual(expect.arrayContaining(['src/']))
    expect(plan.source_paths).not.toContain('db/')
    expect(plan.new_roots).toContain('db/')
    expect(plan.pending_decisions).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'project.source_paths', required: false }),
    ]))
  })

  test('A-10: el plan avisa de árbol sucio y --apply exige --allow-dirty', () => {
    const plan = buildSetupPlan(facts({ dirtyFiles: ['src/a.js'] }), { config: { project: {} } })
    expect(plan.warnings.join(' ')).toContain('sin commitear')
    expect(plan.warnings.join(' ')).toContain('--allow-dirty')
  })

  test('setupDrift queda limpio tras aplicar el plan (config y gitignore)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-setup-'))
    try {
      const f = facts()
      const plan = buildSetupPlan(f, { config: { project: {} } })
      const config = {
        project: {
          base_branch: plan.base_branch,
          source_paths: plan.source_paths,
          source_exceptions: plan.source_exceptions,
          non_source_paths: plan.non_source_paths,
          branch_source: plan.branch_source,
          require_clean_base: plan.require_clean_base,
        },
      }
      const appliedFacts = {
        ...f,
        gitignore: plan.gitignore_additions.join('\n'),
        tracked: f.tracked.filter(p => !plan.git_rm_cached.includes(p)),
      }
      const appliedPlan = { ...plan, git_rm_cached: [] }
      expect(setupDrift(appliedFacts, appliedPlan, config)).toEqual([])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('applyStrictFlags activa strict/required sin borrar config existente', () => {
    const config = {
      project: { name: 'demo', doc_review: 'warn' },
      qa: { shell: 'bash', acceptance_contract: 'legacy' },
      core: { review: 'warn' },
    }
    applyStrictFlags(config)
    expect(config.project.name).toBe('demo')
    expect(config.project.doc_review).toBe('required')
    expect(config.qa.shell).toBe('bash')
    expect(config.qa.acceptance_contract).toBe('strict')
    expect(config.core.review).toBe('required')
  })
})
