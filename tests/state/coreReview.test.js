import { validateCoreReview } from '../../src/state/ticketState.js'

describe('core review', () => {
  test('required sin core_review falla', () => {
    const result = validateCoreReview(null, { required: true })
    expect(result.errors).toContainEqual(expect.stringContaining('falta la decisión'))
  })

  test('final rechaza candidatos propuestos e indecisos', () => {
    const result = validateCoreReview({
      status: 'complete',
      candidates: [{
        capability: 'x', classification: 'reusable_base',
        status: 'proposed', action: 'undecided', origin: 'discovery',
      }],
    }, { final: true })
    expect(result.errors).toContainEqual(expect.stringContaining('status=proposed'))
    expect(result.errors).toContainEqual(expect.stringContaining('undecided'))
  })

  test('update/new exigen artifact y evidence al cierre', () => {
    const result = validateCoreReview({
      status: 'complete',
      candidates: [{
        capability: 'x', classification: 'reusable_base',
        status: 'confirmed', action: 'new', decided_by: 'arquitecto',
      }],
    }, { final: true })
    expect(result.errors).toContainEqual(expect.stringContaining('requiere artifact'))
    expect(result.errors).toContainEqual(expect.stringContaining('requiere evidence'))
  })

  test('no_aplica exige reason; con reason pasa', () => {
    const missing = validateCoreReview({
      status: 'complete',
      candidates: [{
        capability: 'x', classification: 'business_content',
        status: 'confirmed', action: 'no_aplica', decided_by: 'arquitecto',
      }],
    }, { final: true })
    expect(missing.errors).toContainEqual(expect.stringContaining('reason'))

    const ok = validateCoreReview({
      status: 'complete',
      candidates: [{
        capability: 'x', classification: 'business_content',
        status: 'confirmed', action: 'no_aplica', decided_by: 'arquitecto',
        reason: 'regla del negocio',
      }],
    }, { final: true })
    expect(ok.errors).toEqual([])
  })

  test('retire exige reason y evidence al cierre', () => {
    const missing = validateCoreReview({
      status: 'complete',
      candidates: [{
        capability: 'x', classification: 'reusable_base',
        status: 'confirmed', action: 'retire', decided_by: 'arquitecto',
      }],
    }, { final: true })
    expect(missing.errors).toContainEqual(expect.stringContaining('reason para retire'))
    expect(missing.errors).toContainEqual(expect.stringContaining('retire requiere evidence'))

    const ok = validateCoreReview({
      status: 'complete',
      candidates: [{
        capability: 'x', classification: 'reusable_base',
        status: 'confirmed', action: 'retire', decided_by: 'arquitecto',
        reason: 'ya no se sostiene', evidence: ['core show:x'],
      }],
    }, { final: true })
    expect(ok.errors).toEqual([])
  })

  test('conflictos abiertos no pasan al cierre', () => {
    const result = validateCoreReview({
      status: 'complete',
      conflicts: [{ capability: 'x', positions: [] }],
    }, { final: true })
    expect(result.errors).toContainEqual(expect.stringContaining('conflicto'))
  })

  test('waiver exige reason', () => {
    const result = validateCoreReview({
      status: 'pending',
      waiver: { reason: '' },
    })
    expect(result.errors).toContainEqual(expect.stringContaining('waiver'))
  })

  test('decided_by desconocido falla', () => {
    const result = validateCoreReview({
      status: 'complete',
      candidates: [{
        capability: 'x', classification: 'reusable_base',
        status: 'confirmed', action: 'no_aplica', decided_by: 'architect',
        reason: 'x',
      }],
    }, { final: true })
    expect(result.errors).toContainEqual(expect.stringContaining('desconocido'))
  })

  test('ciclos históricos resueltos no bloquean el cierre (CLI-34-01)', () => {
    const result = validateCoreReview({
      status: 'complete',
      candidates: [{
        id: 'cc-x', capability: 'x', classification: 'reusable_base',
        status: 'confirmed', action: 'new', decided_by: 'arquitecto',
        artifact: 'progress/P-1/core/x.core.md', evidence: ['arch_diff'],
      }],
      cycles: [
        {
          gate: 'docs',
          candidates: [{
            id: 'cc-x', capability: 'x', origin: 'discovery',
            status: 'proposed', action: 'undecided',
          }],
        },
        {
          gate: 'tests',
          candidates: [{
            id: 'cc-x', capability: 'x', classification: 'reusable_base',
            status: 'confirmed', action: 'new', decided_by: 'arquitecto',
            artifact: 'progress/P-1/core/x.core.md', evidence: ['arch_diff'],
          }],
        },
      ],
    }, { final: true })
    expect(result.errors).toEqual([])
  })

  test('ciclos sin candidates se colapsan a la última decisión efectiva', () => {
    const result = validateCoreReview({
      status: 'complete',
      cycles: [{
        gate: 'docs',
        candidates: [{ id: 'cc-x', capability: 'x', status: 'proposed', action: 'undecided' }],
      }, {
        gate: 'tests',
        candidates: [{
          id: 'cc-x', capability: 'x', classification: 'reusable_base',
          status: 'confirmed', action: 'new', decided_by: 'arquitecto',
          artifact: 'a.core.md', evidence: ['e'],
        }],
      }],
    }, { final: true })
    expect(result.errors).toEqual([])
  })

  test('confirm exige artifact y evidence y es una acción válida', () => {
    const missing = validateCoreReview({
      status: 'complete',
      candidates: [{
        id: 'cc-x', capability: 'x', classification: 'reusable_base',
        status: 'confirmed', action: 'confirm', decided_by: 'qa',
      }],
    }, { final: true })
    expect(missing.errors).toContainEqual(expect.stringContaining('requiere artifact'))
    expect(missing.errors).toContainEqual(expect.stringContaining('requiere evidence'))

    const ok = validateCoreReview({
      status: 'complete',
      candidates: [{
        id: 'cc-x', capability: 'x', classification: 'reusable_base',
        status: 'confirmed', action: 'confirm', decided_by: 'qa',
        artifact: 'progress/P-1/core/x.core.md', evidence: ['qa verify'],
      }],
    }, { final: true })
    expect(ok.errors).toEqual([])
  })
})
