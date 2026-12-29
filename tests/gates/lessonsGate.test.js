import { evaluateLessonDecisions, lessonsContracts, normalizeLessonDecision } from '../../src/gates/lessonsGate.js'
import { lessonsContractWarnings } from '../../src/scaffold/docContracts.js'
import { ImplOutputSchema, QAMatrixSchema, ReviewOutputSchema } from '../../src/config/schema.js'

const harness = {
  project: {
    doc_contracts: {
      'docs/lecciones.md': { maintainer: 'leader', readers: ['leader', 'qa'], updateWhen: 'cambia una leccion medida' },
    },
  },
}

const defect = { kind: 'product_failed', description: 'type error' }

describe('lessons gate (B-15)', () => {
  test('detecta contrato de lecciones por path/purpose sin hardcodear nombre', () => {
    expect(lessonsContracts(harness).map(c => c.path)).toEqual(['docs/lecciones.md'])
    const custom = { project: { doc_contracts: { 'docs/knowledge-base.md': { purpose: 'Lessons learned', maintainer: 'leader' } } } }
    expect(lessonsContracts(custom).map(c => c.path)).toEqual(['docs/knowledge-base.md'])
    expect(lessonsContracts({ project: {} })).toEqual([])
  })

  test('sin contrato de lecciones o sin defectos no exige nada', () => {
    expect(evaluateLessonDecisions({ harness: { project: {} }, defects: [defect], decisions: [] }).errors).toEqual([])
    expect(evaluateLessonDecisions({ harness, defects: [], decisions: [] }).errors).toEqual([])
  })

  test('con contrato y defectos exige decision explicita; acepta documented con path o waiver', () => {
    const missing = evaluateLessonDecisions({ harness, defects: [defect], decisions: [] })
    expect(missing.errors.join(' ')).toMatch(/lessons\[\]/)

    const documented = evaluateLessonDecisions({
      harness,
      defects: [defect],
      decisions: [normalizeLessonDecision({ statement: 'SDK no exporta X', decision: 'documented', path: 'docs/lecciones.md' })],
    })
    expect(documented.errors).toEqual([])

    const noPath = evaluateLessonDecisions({
      harness,
      defects: [defect],
      decisions: [normalizeLessonDecision({ decision: 'documented' })],
    })
    expect(noPath.errors.join(' ')).toMatch(/requiere path/)

    const waiverNoReason = evaluateLessonDecisions({
      harness,
      defects: [defect],
      decisions: [normalizeLessonDecision({ decision: 'waiver' })],
    })
    expect(waiverNoReason.errors.join(' ')).toMatch(/waiver requiere reason/)

    const waiver = evaluateLessonDecisions({
      harness,
      defects: [defect],
      decisions: [normalizeLessonDecision({ decision: 'waiver', reason: 'convención del repo no lo requiere' })],
    })
    expect(waiver.errors).toEqual([])
  })

  test('B-15 doctor: lessonsContractWarnings avisa si el doc de lecciones no tiene owner/trigger', () => {
    const warnings = lessonsContractWarnings({
      'docs/lecciones.md': { purpose: 'Lecciones medidas' },
      'docs/other.md': { purpose: 'Otra cosa', maintainer: 'leader', updateWhen: 'cambia' },
    }, {})
    expect(warnings.join(' ')).toContain('sin maintainer')
    expect(warnings.join(' ')).toContain('sin updateWhen')
    expect(lessonsContractWarnings({
      'docs/lecciones.md': { maintainer: 'leader', updateWhen: 'cambia una lección medida' },
    }, {})).toEqual([])
  })

  test('los schemas de output aceptan lessons[] sin romper defaults', () => {
    const impl = ImplOutputSchema.parse({
      feature: 'P-1', files_modified: ['src/a.js'], tests_run: [],
      lessons: [{ statement: 'x', decision: 'documented', path: 'docs/lecciones.md' }],
    })
    expect(impl.lessons).toHaveLength(1)
    const qa = QAMatrixSchema.parse({ feature: 'P-1', automated_tests: [], manual_tests: [] })
    expect(qa.lessons).toEqual([])
    const review = ReviewOutputSchema.parse({
      feature: 'P-1', approved: true, findings: [], limitations: [], release: { bump: 'none', reason: 'x' },
    })
    expect(review.lessons).toEqual([])
  })

  test('P-3/P-5: evidence debe ser array y impl acepta mcp_evidence + notes', () => {
    const bad = ImplOutputSchema.safeParse({
      feature: 'P-1', files_modified: ['src/a.js'], tests_run: [],
      lessons: [{ statement: 'x', evidence: 'docs/lecciones.md' }],
    })
    expect(bad.success).toBe(false)
    expect(bad.error.issues[0].message).toContain('Expected array, received string (lessons[].evidence)')

    const ok = ImplOutputSchema.parse({
      feature: 'P-1', files_modified: ['src/a.js'], tests_run: [],
      mcp_evidence: [{ server: 'crm', tool: 'list_objects', summary: 'metadata leída', result_hash: 'abc' }],
      notes: 'no_mcp_reason: sin servidor en este entorno',
    })
    expect(ok.mcp_evidence).toHaveLength(1)
    expect(ok.mcp_evidence[0].result_hash).toBe('abc')
    expect(ok.notes).toContain('no_mcp_reason')
  })
})
