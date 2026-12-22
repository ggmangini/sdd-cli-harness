import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { validateQaChecks } from '../../src/qa/qaValidation.js'
import { latestExecutions, executionReusable } from '../../src/qa/executionLedger.js'
import { runQualityChecks } from '../../src/qa/qualityChecks.js'
import { writeReviewSnapshot } from '../../src/review/snapshot.js'
import { reviewIsCurrent } from '../../src/commands/approve.js'
import { buildTestFingerprints } from '../../src/qa/checkInputHash.js'
import { computeScopedPaths, partitionDirty } from '../../src/commands/mergeScope.js'
import { selectTests } from '../../src/qa/selectTests.js'
import { effectiveCapabilities } from '../../src/agents/capabilities.js'
import { detectGraphifyMigration, activateGeneration, resolveCollections } from '../../src/graphify/generations.js'
import { detectPending, applyPending } from '../../src/migrations/registry.js'
import { closurePlan } from '../../src/state/closure.js'
import { evaluateMergeFacts } from '../../src/state/mergeFacts.js'

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'harness-e2e-ola5-'))
  mkdirSync(join(dir, 'progress', 'P-1', 'specs'), { recursive: true })
  mkdirSync(join(dir, 'src'), { recursive: true })
  mkdirSync(join(dir, 'docs'), { recursive: true })
  writeFileSync(join(dir, 'src', 'a.js'), 'export const a = 1\n')
  writeFileSync(join(dir, 'progress', 'P-1', 'impl.json'), JSON.stringify({
    feature: 'P-1', files_modified: ['src/a.js'], tests_run: [],
  }))
  writeFileSync(join(dir, 'progress', 'P-1', 'specs', 'requirements.md'), '# R\n- R1.1: THE SYSTEM SHALL a.\n')
  writeFileSync(join(dir, 'docs', 'architecture.md'), '# Arch\n')
  writeFileSync(join(dir, 'progress', 'P-1', 'qa_matrix.json'), JSON.stringify({
    feature: 'P-1',
    automated_tests: [{
      name: 'AT-1',
      artifact: 'src/a.js',
      covers: ['R1.1'],
      basis: 'requirement',
      source: ['R1.1'],
      type: 'live-api',
      inputs: { files: ['src/a.js'] },
      check: `node -e "process.exit(0)"`,
    }],
    manual_tests: [],
  }))
  return dir
}

describe('E2E híbrido Ola 5 (stub determinista)', () => {
  test('QA registra ledger, review nace vigente y quality se reutiliza', async () => {
    const dir = fixture()
    try {
      const matrix = JSON.parse(readFileSync(join(dir, 'progress', 'P-1', 'qa_matrix.json'), 'utf8'))
      const first = await validateQaChecks(matrix, dir, { featureId: 'P-1', preImplementation: false })
      expect(first.check_defects).toBe(0)
      const latest = await latestExecutions('P-1', dir)
      expect(latest.get('AT-1').status).toBe('passed')
      expect(latest.get('AT-1').certifiable).toBe(true)

      const fingerprints = await buildTestFingerprints(matrix, 'P-1', dir)
      expect(executionReusable(latest.get('AT-1'), {
        inputHash: fingerprints.get('AT-1'),
        implHash: latest.get('AT-1').impl_hash,
      })).toBe(true)

      await writeReviewSnapshot('P-1', dir)
      writeFileSync(join(dir, 'progress', 'P-1', 'review.json'), JSON.stringify({
        feature: 'P-1', approved: true, findings: [],
      }))
      expect(await reviewIsCurrent('P-1', dir)).toBe(true)

      const quality = [{ name: 'lint', command: `node -e "process.exit(0)"`, blocking: true }]
      const q1 = await runQualityChecks(quality, dir, { featureId: 'P-1', implHash: latest.get('AT-1').impl_hash })
      const q2 = await runQualityChecks(quality, dir, { featureId: 'P-1', implHash: latest.get('AT-1').impl_hash })
      expect(q1.results[0].status).toBe('passed')
      expect(q2.results[0].reused).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('E2E Ola 5: scope, impacto, capabilities, graphify, migración, cierre y merge facts', async () => {
    const dir = fixture()
    try {
      // Scope: declarado + ticket dir; ajeno queda unscoped.
      const ticketDir = join(dir, 'progress', 'P-1')
      const impl = JSON.parse(readFileSync(join(dir, 'progress', 'P-1', 'impl.json'), 'utf8'))
      const scoped = computeScopedPaths({ impl, ticketDir, cwd: dir })
      expect(scoped.has('src/a.js')).toBe(true)
      expect([...scoped].some(p => p.startsWith('progress/P-1/'))).toBe(true)
      const parts = partitionDirty(['src/a.js', 'progress/P-1/impl.json', 'src/other.js'], scoped, dir)
      expect(parts.scoped).toContain('src/a.js')
      expect(parts.unscoped).toContain('src/other.js')

      // Impacto por inputs.
      const tests = [
        { name: 'AT-1', inputs: { files: ['src/a.js'] } },
        { name: 'AT-2', inputs: { files: ['src/b.js'] } },
      ]
      const selection = selectTests({ tests, changedFiles: ['src/a.js'] })
      expect(selection.selected.map(t => t.name)).toContain('AT-1')
      expect(selection.skipped.map(t => t.name)).toContain('AT-2')

      // Capabilities: deny gana; grant prohibido descartado.
      const eff = effectiveCapabilities({ config: { agents: { capabilities: { qa: { deny: ['run_checks'], grant: ['write_source'] } } } }, role: 'qa' })
      expect(eff.grant).not.toContain('run_checks')
      expect(eff.grant).not.toContain('write_source')

      // Graphify: legacy → needs_reindex; activación gen 2.
      expect(detectGraphifyMigration({ state: { project: 'P', files: {} } }).needs_reindex).toBe(true)
      const state2 = activateGeneration({
        state: { active_generation: 1, generations: { '1': { status: 'active' } } },
        generation: 2,
        collections: { project: 'project_p__gen2', core: 'harness_core__gen2' },
      })
      expect(resolveCollections(state2, 'P').project).toBe('project_p__gen2')

      // Migración config v1→v2.
      writeFileSync(join(dir, 'harness.config.json'), JSON.stringify({ project: { name: 'P' }, qa: { test_command: 'npm test' } }))
      expect(await detectPending(dir)).toContain('config-v1-to-v2')
      await applyPending(dir)
      expect(JSON.parse(readFileSync(join(dir, 'harness.config.json'), 'utf8')).config_version).toBe(2)

      // Cierre: done sin evidencia se reabre; con evidencia completa cierra.
      const reopened = closurePlan(
        { done: true, merged: true, tag: 'v1', jira_done: true, bookkeeping: true, facts: {}, evidence: [] },
        { require_remote: true, require_tag: true, require_jira_done: true },
      )
      expect(reopened.reopened).toBe(true)
      expect(reopened.done).toBe(false)
      const closed = closurePlan(
        { done: true, merged: true, tag: 'v1', jira_done: true, bookkeeping: true, facts: { merge_commit: 'abc', tag_sha: 'def', jira_status: 'Done' }, evidence: [{ step: 'bookkeeping' }] },
        { require_remote: true, require_tag: true, require_jira_done: true },
      )
      expect(closed.complete).toBe(true)

      // Merge facts.
      expect(evaluateMergeFacts({ mode: 'pr', pr: { state: 'MERGED' }, isAncestor: true }).merged).toBe(true)
      expect(evaluateMergeFacts({ mode: 'pr', pr: { state: 'CLOSED', merged: false }, isAncestor: false }).merged).toBe(false)
      expect(evaluateMergeFacts({ mode: 'offline', isAncestor: true })).toMatchObject({ merged: true, degraded: true })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
