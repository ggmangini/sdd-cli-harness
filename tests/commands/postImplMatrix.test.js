import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { writeQaPostImplHandoff, writeReviewHandoff } from '../../src/commands/approve.js'

const root = process.cwd()
const read = rel => readFileSync(join(root, rel), 'utf8')

function tempTicket() {
  const cwd = mkdtempSync(join(tmpdir(), 'harness-post-impl-'))
  mkdirSync(join(cwd, 'progress', 'T-1', 'specs'), { recursive: true })
  mkdirSync(join(cwd, 'docs'), { recursive: true })
  writeFileSync(join(cwd, 'progress', 'T-1', 'state.json'), JSON.stringify({
    ticket: 'T-1', version: 1,
    environment_preflight: {
      status: 'ok',
      results: [{ kind: 'introspection' }],
      mcp_catalog: [{ name: 'crm', tools: [] }],
    },
  }))
  writeFileSync(join(cwd, 'progress', 'T-1', 'specs', 'requirements.md'), '# Requirements\n')
  writeFileSync(join(cwd, 'progress', 'T-1', 'specs', 'design.md'), '# Design\n')
  writeFileSync(join(cwd, 'progress', 'T-1', 'specs', 'tasks.md'), '# Tasks\n')
  writeFileSync(join(cwd, 'progress', 'T-1', 'discovery.json'), JSON.stringify({ feature: 'T-1', arch_impact: false }))
  writeFileSync(join(cwd, 'progress', 'T-1', 'impl.json'), JSON.stringify({
    feature: 'T-1', files_modified: ['src/a.js'], gates: [],
  }))
  writeFileSync(join(cwd, 'docs', 'architecture.md'), '# Arch\n')
  return cwd
}

describe('cambio de fase QA (qa.post_impl_matrix)', () => {
  test('D1/D2/D7: Gate 1 omite matriz/TCs sólo con el flag y Gate 2 los toma', () => {
    const src = read('src/commands/approve.js')
    expect(src).toContain("const postImplMatrix = harness?.qa?.post_impl_matrix === true")
    expect(src).toContain('if (!postImplMatrix) {')
    expect(src).toContain('} // fin del bloque de matriz legacy en Gate 1')
    expect(src).toContain('postImplMatrix ? null : currentHash')
    expect(src).toContain('matrix_hash: postImplMatrix ? null : currentHash')
    // Gate 2: handoff QA post-impl cuando falta la matriz, validación §4.5 y checkTestsGate con flag.
    expect(src).toContain('if (postImplMatrix && !await pathExists(qaMatrixPathForGate2))')
    expect(src).toContain('await writeQaPostImplHandoff(featureId, cwd)')
    expect(src).toContain('postImplMatrix: true,')
    expect(src).toMatch(/checkTestsGate\(featureId, cwd, \{[\s\S]{0,220}postImplMatrix/)
    // Handoff al programador sin matriz ni tests_run obligatorio en modo nuevo.
    expect(src).toMatch(/postImplMatrix\s*\? null : await readOutput\('qa'/)
    expect(src).toContain('opcional/legacy')
  })

  test('6.6: handoff post-impl a QA incluye impl/specs/entorno y criterio §4.5', async () => {
    const cwd = tempTicket()
    try {
      await writeQaPostImplHandoff('T-1', cwd)
      const current = readFileSync(join(cwd, 'progress', 'current.md'), 'utf8')
      expect(current).toContain('QA Matrix (post-implementation)')
      expect(current).toContain('Criterio de admisibilidad §4.5')
      expect(current).toContain('impl.json')
      expect(current).toContain('specs/requirements.md')
      expect(current).toContain('environment_preflight')
      expect(current).toContain('playwright.config.ts')
      expect(current).toContain('testMatch')
      expect(current).toContain('review_input.json')
    } finally { rmSync(cwd, { recursive: true, force: true }) }
  })

  test('CLI-2/D5: el handoff QA→reviewer genera review_input.json antes del reviewer', async () => {
    const cwd = tempTicket()
    try {
      const wrote = await writeReviewHandoff('T-1', cwd)
      expect(wrote).not.toBe(false)
      expect(existsSync(join(cwd, 'progress', 'T-1', 'review_input.json'))).toBe(true)
      const snapshot = JSON.parse(readFileSync(join(cwd, 'progress', 'T-1', 'review_input.json'), 'utf8'))
      expect(snapshot.feature).toBe('T-1')
      expect(snapshot.scope_hash).toBeTruthy()
      const current = readFileSync(join(cwd, 'progress', 'current.md'), 'utf8')
      expect(current).toContain('Code Review')
      expect(current).toContain('review_input.json')
    } finally { rmSync(cwd, { recursive: true, force: true }) }
  })
})
