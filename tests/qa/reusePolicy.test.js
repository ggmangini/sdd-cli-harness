import { resolveQaReusePolicy } from '../../src/qa/reusePolicy.js'

describe('política de reuso QA/Gate2', () => {
  test('qa-validate reutiliza evidencia certificada salvo --full/--force', () => {
    expect(resolveQaReusePolicy({ surface: 'qa-validate', options: {} })).toMatchObject({
      reuse: true, force: false, consumeWithinGate: false,
    })
    expect(resolveQaReusePolicy({ surface: 'qa-validate', options: { full: true } })).toMatchObject({
      reuse: false, force: true, full: true,
    })
    expect(resolveQaReusePolicy({ surface: 'qa-validate', options: { force: true } })).toMatchObject({
      reuse: false, force: true,
    })
    expect(resolveQaReusePolicy({ surface: 'qa-validate', options: { test: 'AT-1' } })).toMatchObject({
      reuse: false,
    })
  })

  test('Gate 2 reutiliza evidencia por hash y la consume dentro del gate', () => {
    expect(resolveQaReusePolicy({ surface: 'gate', options: {} })).toMatchObject({
      reuse: true, force: false, consumeWithinGate: true,
    })
    expect(resolveQaReusePolicy({ surface: 'gate', options: { full: true } })).toMatchObject({
      reuse: false, force: true, full: true,
    })
  })
})
