import { readFileSync } from 'fs'
import { join } from 'path'

const root = process.cwd()
const read = rel => readFileSync(join(root, rel), 'utf8')

describe('regresiones de flujo PRYE9Q2-20', () => {
  test('F-13: loopResult está declarado en scope de función', () => {
    const src = read('src/commands/approve.js')
    expect(src).toMatch(/let loopResult = null/)
    expect(src).not.toMatch(/const loopResult\s*=/)
  })

  test('F-02: el sello de Gate 2 ocurre antes de marcar TCs', () => {
    const src = read('src/commands/approve.js')
    const seal = src.indexOf("await recordGateApproval(featureId, 'tests'")
    const tcs = src.indexOf('await markGate2Automated(featureId, qaMatrixEarly,')
    expect(seal).toBeGreaterThan(-1)
    expect(tcs).toBeGreaterThan(-1)
    expect(seal).toBeLessThan(tcs)
    expect(src).not.toMatch(/recordGateApproval\(featureId, 'tests',[\s\S]{0,400}\.catch\(\(\) => \{\}\)/)
  })

  test('F-06: start bloquea preguntas blocks_progress', () => {
    const src = read('src/commands/start.js')
    expect(src).toContain("q?.impact === 'blocks_progress'")
    expect(src).toContain('runEnvironmentPreflight')
  })

  test('F-12: merge persiste manual_done/confirm_merge y avisa --manual-done en tests', () => {
    const approve = read('src/commands/approve.js')
    expect(approve).toContain('manual_done: true')
    expect(approve).toContain('confirm_merge: true')
    expect(approve).toContain('--manual-done solo aplica')
    const mergeState = read('src/state/mergeState.js')
    expect(mergeState).toContain('manual_done:')
    expect(mergeState).toContain('confirm_merge:')
  })

  test('matriz provisional: Gate 1 registra pendientes y Gate 2 los exige', () => {
    const approve = read('src/commands/approve.js')
    expect(approve).toContain('provisional_probe_checks')
    expect(approve).toContain('passedProbeCommands')
    const schema = read('src/config/schema.js')
    expect(schema).toContain('provisional_matrix')
  })

  test('core: approve merge pregunta y registra promoción', () => {
    const src = read('src/commands/approve.js')
    expect(src).toContain("askConfirm('promoteCore'")
    expect(src).toContain('promotion_decision')
    expect(src).toContain('promoteToCore')
  })
})
