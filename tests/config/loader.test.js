import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  loadHarnessConfig,
  loadEffectiveConfig,
  filterLocalOverrides,
  isLocalAllowed,
} from '../../src/config/loader.js'

function makeDir(base = {}, local = null) {
  const dir = mkdtempSync(join(tmpdir(), 'harness-loader-'))
  writeFileSync(join(dir, 'harness.config.json'), JSON.stringify({
    project: { name: 'demo', jira_project: 'DEMO', github_repo: '' },
    resources: { min_free_ram_gb: 4 },
    jira: {
      filter_by_assignee: true,
      status_map: {},
      excluded_statuses: [],
      architecture_epic_id: null,
      transitions: { in_review: null, in_progress: null, qa_status: null, reopen: null, done: null },
    },
    graphify: { enabled: false },
    ...base,
  }, null, 2))
  if (local) writeFileSync(join(dir, 'harness.config.local.json'), JSON.stringify(local, null, 2))
  return dir
}

describe('loadHarnessConfig + override local', () => {
  test('harness.config.local.json sobreescribe deploy.targets sin tocar el base', async () => {
    const dir = makeDir(
      { deploy: { targets: [{ name: 'base', adapter: 'root' }] } },
      { deploy: { targets: [{ name: 'local', adapter: 'root', host: 'h', path: '/srv' }] } }
    )
    try {
      const merged = await loadHarnessConfig(dir)
      expect(merged.deploy.targets).toHaveLength(1)
      expect(merged.deploy.targets[0].name).toBe('local')
      const baseOnly = await loadHarnessConfig(dir, { mergeLocal: false })
      expect(baseOnly.deploy.targets[0].name).toBe('base')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('tolera BOM en harness.config.json', async () => {
    const dir = makeDir({}, null)
    try {
      const raw = await import('fs/promises').then(m => m.readFile(join(dir, 'harness.config.json'), 'utf8'))
      writeFileSync(join(dir, 'harness.config.json'), '\uFEFF' + raw)
      const cfg = await loadHarnessConfig(dir)
      expect(cfg.project.jira_project).toBe('DEMO')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('normaliza default_branch legado a base_branch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-loader-'))
    try {
      writeFileSync(join(dir, 'harness.config.json'), JSON.stringify({
        project: { name: 'demo', jira_project: 'DEMO', github_repo: '', default_branch: 'develop' },
        resources: { min_free_ram_gb: 4 },
        jira: {
          filter_by_assignee: true, status_map: {}, excluded_statuses: [],
          architecture_epic_id: null,
          transitions: { in_review: null, in_progress: null, qa_status: null, reopen: null, done: null },
        },
        graphify: { enabled: false },
      }))
      const cfg = await loadHarnessConfig(dir)
      expect(cfg.project.base_branch).toBe('develop')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('config local inválida falla con mensaje accionable', async () => {
    const dir = makeDir({}, null)
    try {
      writeFileSync(join(dir, 'harness.config.local.json'), '{ roto')
      await expect(loadHarnessConfig(dir)).rejects.toThrow(/harness\.config\.local\.json/)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('allowlist de local (18.1.1)', () => {
  test('isLocalAllowed acepta prefijos permitidos y rechaza el resto', () => {
    expect(isLocalAllowed('deploy.targets')).toBe(true)
    expect(isLocalAllowed('deploy.enabled')).toBe(false)
    expect(isLocalAllowed('qa.runner.timeout_ms')).toBe(true)
    expect(isLocalAllowed('qa.runner.command')).toBe(false)
    expect(isLocalAllowed('qa.environment.container')).toBe(true)
    expect(isLocalAllowed('qa.environments.local.api_url')).toBe(true)
    expect(isLocalAllowed('qa.environments.ci.api_url')).toBe(false)
    expect(isLocalAllowed('agents.runner')).toBe(true)
    expect(isLocalAllowed('project.source_paths')).toBe(false)
  })

  test('filterLocalOverrides desciende nodos intermedios y prohíbe hojas', () => {
    const { allowed, forbidden } = filterLocalOverrides({
      deploy: { targets: [{ name: 'local' }], enabled: true },
      qa: { environment: { container: 'app' }, quality_reuse: 'repo' },
    })
    expect(allowed.deploy.targets).toEqual([{ name: 'local' }])
    expect(allowed.deploy.enabled).toBeUndefined()
    expect(allowed.qa.environment.container).toBe('app')
    expect(allowed.qa.quality_reuse).toBeUndefined()
    expect(forbidden).toContain('deploy.enabled')
    expect(forbidden).toContain('qa.quality_reuse')
  })

  test('filterLocalOverrides prohíbe un entorno que no sea local', () => {
    const { allowed, forbidden } = filterLocalOverrides({
      qa: {
        environment: { container: 'app' },
        environments: { ci: { api_url: 'http://api' } },
      },
    })
    expect(allowed.qa.environment.container).toBe('app')
    expect(allowed.qa.environments).toBeUndefined()
    expect(forbidden).toContain('qa.environments')
  })
})

describe('loadEffectiveConfig por capas', () => {
  test('una clave prohibida en local se ignora y gana shared', async () => {
    const dir = makeDir(
      { qa: { quality_reuse: 'repo' } },
      { qa: { quality_reuse: 'ticket' } },
    )
    try {
      const cfg = await loadHarnessConfig(dir)
      expect(cfg.qa.quality_reuse).toBe('repo')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('una clave permitida en local gana sobre shared', async () => {
    const dir = makeDir(
      { qa: { runner: { timeout_ms: 30000 } } },
      { qa: { runner: { timeout_ms: 42000 } } },
    )
    try {
      const cfg = await loadHarnessConfig(dir)
      expect(cfg.qa.runner.timeout_ms).toBe(42000)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('devuelve hashes por capa; local_sha256 null sin local', async () => {
    const dir = makeDir({}, null)
    try {
      const withoutLocal = await loadEffectiveConfig(dir)
      expect(withoutLocal.hashes.shared_sha256).toMatch(/^[a-f0-9]{64}$/)
      expect(withoutLocal.hashes.local_sha256).toBeNull()

      writeFileSync(join(dir, 'harness.config.local.json'), JSON.stringify({
        qa: { runner: { timeout_ms: 42000 } },
      }))
      const withLocal = await loadEffectiveConfig(dir)
      expect(withLocal.hashes.local_sha256).toMatch(/^[a-f0-9]{64}$/)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('en CI ignora local salvo HARNESS_ALLOW_LOCAL_CONFIG=1', async () => {
    const dir = makeDir(
      { qa: { runner: { timeout_ms: 30000 } } },
      { qa: { runner: { timeout_ms: 42000 } } },
    )
    const prev = process.env.HARNESS_ALLOW_LOCAL_CONFIG
    try {
      const inCi = await loadEffectiveConfig(dir, { ci: true })
      expect(inCi.effective.qa.runner.timeout_ms).toBe(30000)

      process.env.HARNESS_ALLOW_LOCAL_CONFIG = '1'
      const allowed = await loadEffectiveConfig(dir, { ci: true })
      expect(allowed.effective.qa.runner.timeout_ms).toBe(42000)
    } finally {
      if (prev === undefined) delete process.env.HARNESS_ALLOW_LOCAL_CONFIG
      else process.env.HARNESS_ALLOW_LOCAL_CONFIG = prev
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
