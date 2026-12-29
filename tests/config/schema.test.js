import {
  HarnessConfigSchema,
  ImplOutputSchema,
  QAMatrixSchema,
  DiscoveryOutputSchema,
  ReviewOutputSchema,
  CoreReviewSchema,
} from '../../src/config/schema.js'

describe('schema de artefactos (Fase D)', () => {
  test('impl.json acepta manual, not_run y blocked', () => {
    const parsed = ImplOutputSchema.parse({
      feature: 'P-1',
      files_modified: ['src/a.js'],
      tests_run: [
        { name: 'AT-1', status: 'passed', jira_test_case_id: 'TC-1' },
        { name: 'AT-2', status: 'failed', jira_test_case_id: 'TC-2', reason: '500' },
        { name: 'AT-3', status: 'manual', jira_test_case_id: 'TC-3' },
        { name: 'AT-4', status: 'not_run', jira_test_case_id: 'TC-4', reason: 'ya instalado' },
        { name: 'AT-5', status: 'blocked', jira_test_case_id: 'TC-5', reason: 'dependencia' },
      ],
    })
    expect(parsed.tests_run.map(t => t.status)).toEqual([
      'passed', 'failed', 'manual', 'not_run', 'blocked',
    ])
  })

  test('A-09: deploy.enabled distingue no aplica de vacío', () => {
    const base = { project: {}, resources: {}, jira: {}, graphify: {} }
    const disabled = HarnessConfigSchema.parse({
      ...base,
      deploy: { enabled: false, targets: [] },
    })
    expect(disabled.deploy.enabled).toBe(false)
    const legacy = HarnessConfigSchema.parse(base)
    expect(legacy.deploy.enabled).toBe(true)
  })

  test('A-37: requires_data_restore sobrevive al schema de deploy', () => {
    const parsed = HarnessConfigSchema.parse({
      project: {}, resources: {}, jira: {}, graphify: {},
      deploy: { targets: [{ name: 'prod', adapter: 'root', requires_data_restore: true }] },
    })
    expect(parsed.deploy.targets[0].requires_data_restore).toBe(true)
  })

  test('A-26: project.tracker.issue_types sobrevive al schema', () => {
    const parsed = HarnessConfigSchema.parse({
      project: { tracker: { issue_types: { 'Sub-task': 'Subtarea' } } },
      resources: {}, jira: {}, graphify: {},
    })
    expect(parsed.project.tracker.issue_types).toEqual({ 'Sub-task': 'Subtarea' })
  })

  test('discovery/review aceptan la decisión de release', () => {
    const discovery = DiscoveryOutputSchema.parse({
      feature: 'P-1',
      release: { bump: 'minor', reason: 'nuevo endpoint' },
    })
    expect(discovery.release).toEqual({ bump: 'minor', reason: 'nuevo endpoint' })
    const review = ReviewOutputSchema.parse({
      feature: 'P-1', approved: true,
      findings: [
        { severity: 'blocking', description: 'falta R1' },
        { severity: 'risk', description: 'deuda menor' },
      ],
      release: { bump: 'none', reason: 'solo docs' },
    })
    expect(review.release.bump).toBe('none')
    expect(review.findings[0].severity).toBe('blocking')
  })

  test('prompt_overrides acepta legacy (array) y versionado (objeto)', () => {
    const legacy = HarnessConfigSchema.parse({
      project: { prompt_overrides: ['reviewer'] },
      resources: {},
      jira: {},
      graphify: {},
    })
    expect(legacy.project.prompt_overrides).toEqual(['reviewer'])

    const versioned = HarnessConfigSchema.parse({
      project: { prompt_overrides: { reviewer: 'prompts/reviewer.md' } },
      resources: {},
      jira: {},
      graphify: {},
    })
    expect(versioned.project.prompt_overrides.reviewer).toBe('prompts/reviewer.md')
  })

  test('context_docs_by_role y doc_maintenance aceptan overrides', () => {
    const parsed = HarnessConfigSchema.parse({
      project: {
        context_docs_by_role: { leader: ['docs/cli-criteria.md'] },
        doc_maintenance: { 'docs/specs.md': { maintainer: 'spec_author' } },
      },
      resources: {},
      jira: {},
      graphify: {},
    })
    expect(parsed.project.context_docs_by_role.leader).toEqual(['docs/cli-criteria.md'])
    expect(parsed.project.doc_maintenance['docs/specs.md'].maintainer).toBe('spec_author')
  })

  test('tickets_to_create acepta create/harness_ready', () => {
    const parsed = DiscoveryOutputSchema.parse({
      feature: 'P-1',
      tickets_to_create: [{
        summary: 'Sub', type: 'Task', create: null, harness_ready: null,
      }],
    })
    expect(parsed.tickets_to_create[0]).toMatchObject({
      create: null, harness_ready: null,
    })
  })

  test('versioning sobrevive al schema (sin default que pise file)', () => {
    const parsed = HarnessConfigSchema.parse({
      project: { versioning: { file: 'VERSION' } },
      resources: {}, jira: {}, graphify: {},
    })
    expect(parsed.project.versioning).toMatchObject({ file: 'VERSION' })
  })

  test('A-33/A-41: defaults de impact y transiciones obligatorias', () => {
    const parsed = HarnessConfigSchema.parse({
      project: {}, resources: {}, jira: {}, graphify: {}, qa: {},
    })
    expect(parsed.qa.impact.include_ticket_artifacts).toBe(false)
    expect(parsed.jira.transitions_required).toEqual([])
  })

  test('discovery/review aceptan contexto, open questions y limitations', () => {
    const discovery = DiscoveryOutputSchema.parse({
      feature: 'P-1',
      context: {
        status: 'partial',
        sources: ['progress/P-1/context.md'],
        missing: ['graphify'],
        graphify: 'degraded',
      },
      open_questions: [{
        description: 'falta dato',
        impact: 'conditions_result',
        owner: 'human',
      }],
    })
    expect(discovery.context.status).toBe('partial')
    expect(discovery.open_questions[0].impact).toBe('conditions_result')

    const review = ReviewOutputSchema.parse({
      feature: 'P-1',
      approved: true,
      findings: [{
        severity: 'risk', object: 'process',
        impact: 'conditions_interpretation', description: 'límite',
      }],
      limitations: [{ description: 'sin shell' }],
      open_questions: [{ description: 'duda', impact: 'informational' }],
    })
    expect(review.findings[0].object).toBe('process')
    expect(review.limitations[0].impact).toBe('conditions_interpretation')
    expect(review.open_questions[0].impact).toBe('informational')
  })

  test('graphify.context usa 250k y 15% por defecto', () => {
    const parsed = HarnessConfigSchema.parse({
      project: {}, resources: {}, jira: {}, graphify: {},
    })
    expect(parsed.graphify.context.context_window_tokens).toBe(250000)
    expect(parsed.graphify.context.max_context_fraction).toBe(0.15)
    expect(parsed.graphify.context.max_items).toBe(12)
    expect(parsed.graphify.context.defer_dir).toBe('.harness/graphify')
  })

  test('discovery/impl aceptan contrato de reutilización y refactor', () => {
    const discovery = DiscoveryOutputSchema.parse({
      feature: 'P-1',
      reuse: [{
        capability: 'moneda',
        mode: 'reference',
        fit: 'exact',
        existing: [{ path: 'src/currency.ts', symbol: 'resolveCurrency' }],
      }],
    })
    expect(discovery.reuse[0].mode).toBe('reference')

    const impl = ImplOutputSchema.parse({
      feature: 'P-1',
      files_modified: ['src/a.ts'],
      tests_run: [],
      reused: [{ path: 'src/currency.ts', symbol: 'resolveCurrency', via: 'import' }],
      new_symbols: [{
        path: 'src/a.ts', symbol: 'nuevo', why_not_reuse: 'no existe', evidence: ['graphify:x'],
      }],
      refactors: [{
        reason: 'duplicado', from: ['src/a.ts'], to: 'src/common.ts',
        call_sites: ['src/a.ts'], tests: ['AT-1'], risk: 'low',
      }],
    })
    expect(impl.reused[0].symbol).toBe('resolveCurrency')
    expect(impl.refactors[0].risk).toBe('low')
  })

  test('qa matrix acepta global y duplicate_intentional', () => {
    const parsed = QAMatrixSchema.parse({
      feature: 'P-1',
      automated_tests: [{
        name: 'AT-GLOBAL', description: 'd', steps: 's', expected: 'e',
        check: 'node -e "process.exit(0)"',
        global: true,
        duplicate_intentional: true,
      }],
      manual_tests: [],
    })
    expect(parsed.automated_tests[0].global).toBe(true)
    expect(parsed.automated_tests[0].duplicate_intentional).toBe(true)
  })

  test('qa matrix acepta result, checks.kind, core_candidates y doc_impact', () => {
    const parsed = QAMatrixSchema.parse({
      feature: 'P-1',
      automated_tests: [{
        name: 'AT-INSTALL', description: 'd', steps: 's', expected: 'e',
        result: 'El metadata queda instalado y visible',
        result_kind: 'state',
        checks: [
          { command: 'app apply', kind: 'action', mutates: true, run_once: true },
          { command: 'app metadata show', kind: 'verify', read_only: true },
        ],
      }],
      manual_tests: [],
      core_candidates: [{
        capability: 'metadata installable',
        classification: 'reusable_base',
        origin: 'qa',
        status: 'confirmed',
        action: 'new',
        decided_by: 'qa',
        artifact: 'progress/P-1/core/metadata.core.md',
        evidence: ['core show:…'],
      }],
      doc_impact: { status: 'updated', docs: [{ path: 'docs/verification.md' }] },
    })
    expect(parsed.automated_tests[0].result_kind).toBe('state')
    expect(parsed.automated_tests[0].checks[1].kind).toBe('verify')
    expect(parsed.core_candidates[0].action).toBe('new')
    expect(parsed.doc_impact.status).toBe('updated')
  })

  test('discovery/impl/review aceptan core_candidates y doc_impact', () => {
    const candidate = {
      capability: 'x', classification: 'business_content', origin: 'discovery',
    }
    const discovery = DiscoveryOutputSchema.parse({
      feature: 'P-1', release: { bump: 'none', reason: 'x' },
      core_candidates: [candidate],
      doc_impact: { status: 'handoff', docs: [{ path: 'docs/runbook.md', owner: 'leader', reason: 'x' }] },
    })
    expect(discovery.core_candidates[0].status).toBe('proposed')
    expect(discovery.doc_impact.status).toBe('handoff')

    const impl = ImplOutputSchema.parse({
      feature: 'P-1', files_modified: ['src/a.js'], tests_run: [],
      core_candidates: [candidate],
      doc_impact: { status: 'none' },
    })
    expect(impl.core_candidates).toHaveLength(1)

    const review = ReviewOutputSchema.parse({
      feature: 'P-1', approved: true,
      findings: [{ severity: 'risk', object: 'docs', description: 'doc viejo' }],
      release: { bump: 'none', reason: 'x' },
      core_candidates: [candidate],
      doc_impact: { status: 'open', docs: [{ path: 'docs/runbook.md', reason: 'falta owner' }] },
    })
    expect(review.findings[0].object).toBe('docs')
    expect(review.core_candidates).toHaveLength(1)
  })

  test('config acepta core.review y project.doc_review', () => {
    const parsed = HarnessConfigSchema.parse({
      project: { doc_review: 'required' },
      resources: {}, jira: {}, graphify: {},
      core: { review: 'required' },
    })
    expect(parsed.core.review).toBe('required')
    expect(parsed.project.doc_review).toBe('required')
    const legacy = HarnessConfigSchema.parse({ project: {}, resources: {}, jira: {}, graphify: {} })
    expect(legacy.core.review).toBe('warn')
    expect(legacy.project.doc_review).toBe('warn')
  })

  test('CoreReviewSchema acepta candidatos, ciclos y conflictos', () => {
    const parsed = CoreReviewSchema.parse({
      status: 'pending',
      candidates: [{ capability: 'x', action: 'new', decided_by: 'arquitecto' }],
      cycles: [{ gate: 'docs', candidates: [{ capability: 'y', status: 'rejected' }] }],
      conflicts: [{ capability: 'x', positions: [{ role: 'arquitecto', action: 'update' }] }],
    })
    expect(parsed.status).toBe('pending')
    expect(parsed.candidates[0].action).toBe('new')
    expect(parsed.conflicts[0].positions[0].role).toBe('arquitecto')
  })

  test('D7: qa.post_impl_matrix default false y acepta true', () => {
    const legacy = HarnessConfigSchema.parse({ project: {}, resources: {}, jira: {}, graphify: {} })
    expect(legacy.qa.post_impl_matrix).toBe(false)
    const next = HarnessConfigSchema.parse({
      project: {}, resources: {}, jira: {}, graphify: {},
      qa: { post_impl_matrix: true },
    })
    expect(next.qa.post_impl_matrix).toBe(true)
  })
})
