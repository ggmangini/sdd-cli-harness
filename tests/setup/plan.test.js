import {
  emptyPlan,
  emptySections,
  planBoundary,
  refreshPlan,
  markApplied,
  setDecision,
  requiredPending,
  optionalPending,
  planStaleness,
  readPlan,
  writePlan,
} from '../../src/setup/plan.js'
import { buildProposal } from '../../src/setup/proposal.js'
import { buildObservations } from '../../src/setup/observations.js'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

function facts(overrides = {}) {
  return {
    isRepo: true,
    tracked: ['src/a.js', 'db/001.sql', 'package.json', 'harness.config.json'],
    presentFiles: ['src/a.js', 'db/001.sql', 'package.json', 'harness.config.json'],
    trackedIgnored: [],
    ignoredStatus: [],
    dirtyFiles: [],
    gitignore: '',
    roots: [
      { root: 'src/', count: 1, sample: ['src/a.js'] },
      { root: 'db/', count: 1, sample: ['db/001.sql'] },
      { root: '.', count: 2, sample: ['package.json'] },
    ],
    lockfiles: [],
    manifests: ['package.json', 'harness.config.json'],
    remoteDefaultBranch: 'main',
    localBranches: ['main'],
    hasOrigin: true,
    hasLocalConfig: false,
    ...overrides,
  }
}

describe('setup plan contract', () => {
  test('refreshPlan reescribe observaciones/propuesta pero preserva decisions', () => {
    const existing = setDecision(
      emptyPlan({ observations: { facts_sha256: 'old' }, proposal: {} }),
      'project.merge_policy',
      'pr'
    )
    const refreshed = refreshPlan(existing, {
      observations: { facts_sha256: 'new' },
      proposal: { base_branch: 'main' },
    })
    expect(refreshed.observations.facts_sha256).toBe('new')
    expect(refreshed.decisions['project.merge_policy'].value).toBe('pr')
    expect(refreshed.decisions['project.merge_policy'].accepted).toBe(true)
  })

  test('markApplied registra el hash de la config aplicada', () => {
    const plan = markApplied(emptyPlan({ observations: {}, proposal: {} }), { project: { name: 'x' } })
    expect(plan.applied_config_sha256).toMatch(/^[a-f0-9]{64}$/)
    expect(plan.applied_at).toBeTruthy()
  })

  test('un plan es obsoleto si cambian los hechos del repo', () => {
    const f1 = facts()
    const f2 = facts({ tracked: [...f1.tracked, 'services/billing/a.js'] })
    const obs1 = buildObservations(f1, { project: {} })
    const obs2 = buildObservations(f2, { project: {} })
    const plan = emptyPlan({ observations: obs1, proposal: {} })
    expect(planStaleness(plan, obs1, obs1.config_sha256).stale).toBe(false)
    expect(planStaleness(plan, obs2, obs2.config_sha256).stale).toBe(true)
  })

  test('la config aplicada por el propio plan no lo vuelve obsoleto', () => {
    const f = facts()
    const before = buildObservations(f, { project: { merge_policy: 'local' } })
    const after = buildObservations(f, { project: { merge_policy: 'pr' } })
    const plan = markApplied(emptyPlan({ observations: before, proposal: {} }), { project: { merge_policy: 'pr' } })
    const result = planStaleness(plan, after, after.config_sha256)
    expect(result.stale).toBe(false)
  })

  test('requiredPending ignora decisiones aceptadas y respeta opcionales', () => {
    const proposal = buildProposal(facts(), {
      config: { project: { base_branch: 'master', branch_source: 'local', source_paths: ['src/'] } },
    })
    expect(requiredPending(proposal, {}).map(d => d.field)).toContain('project.base_branch')
    const decided = { 'project.base_branch': { value: 'main', accepted: true } }
    expect(requiredPending(proposal, decided)).toEqual([])
    expect(optionalPending(proposal, decided).map(d => d.field)).toContain('project.source_paths')
  })

  test('un plan corrupto no se ignora: readPlan falla', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-plan-'))
    try {
      mkdirSync(join(dir, '.harness', 'setup'), { recursive: true })
      writeFileSync(join(dir, '.harness', 'setup', 'plan.json'), '{ roto')
      await expect(readPlan(dir)).rejects.toThrow(/no es JSON válido/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('v2: emptyPlan usa sections.boundary y version 2', () => {
    const plan = emptyPlan({ proposal: { base_branch: 'main' } })
    expect(plan.version).toBe(2)
    expect(plan.sections.boundary.base_branch).toBe('main')
    expect(planBoundary(plan).base_branch).toBe('main')
    expect(emptySections().profile).toEqual({ fields: {} })
  })

  test('readPlan migra v1 (proposal → sections.boundary) sin perder decisiones', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-plan-'))
    try {
      mkdirSync(join(dir, '.harness', 'setup'), { recursive: true })
      writeFileSync(join(dir, '.harness', 'setup', 'plan.json'), JSON.stringify({
        version: 1,
        observations: { facts_sha256: 'abc' },
        proposal: { base_branch: 'main', source_paths: ['src/'] },
        decisions: { 'project.base_branch': { value: 'main', accepted: true } },
      }))
      const plan = await readPlan(dir)
      expect(plan.version).toBe(2)
      expect(plan.sections.boundary.base_branch).toBe('main')
      expect(plan.decisions['project.base_branch'].value).toBe('main')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('writePlan escribe v2', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-plan-'))
    try {
      await writePlan(dir, emptyPlan({ proposal: { base_branch: 'main' } }))
      const raw = JSON.parse(await import('fs/promises').then(m => m.readFile(join(dir, '.harness', 'setup', 'plan.json'), 'utf8')))
      expect(raw.version).toBe(2)
      expect(raw.sections.boundary.base_branch).toBe('main')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
