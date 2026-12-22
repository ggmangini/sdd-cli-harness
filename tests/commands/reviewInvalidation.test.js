import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync, statSync } from 'fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'os'
import { join } from 'path'
import { reviewIsCurrent } from '../../src/commands/approve.js'
import { reviewScopeHash } from '../../src/qa/reviewScope.js'
import { syncImplFilesModified } from '../../src/state/progress.js'
import { hashFile } from '../../src/state/ticketState.js'

function makeDir() {
  const dir = mkdtempSync(join(tmpdir(), 'harness-review-current-'))
  mkdirSync(join(dir, 'progress', 'P-1'), { recursive: true })
  writeFileSync(join(dir, 'progress', 'P-1', 'impl.json'), '{"files_modified":["src/a.js"]}')
  return dir
}

function setReview(dir, { approved = true, older = false } = {}) {
  const file = join(dir, 'progress', 'P-1', 'review.json')
  writeFileSync(file, JSON.stringify({ feature: 'P-1', approved, findings: [] }))
  const now = Date.now() / 1000
  const reviewTime = older ? now - 100 : now + 100
  utimesSync(file, reviewTime, reviewTime)
}

describe('invalidación selectiva del review (HC-14)', () => {
  test('review legacy sin scope_hash/impl_hash no es vigente (sin mtime)', async () => {
    const dir = makeDir()
    try {
      setReview(dir)
      expect(await reviewIsCurrent('P-1', dir)).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('review más viejo que el impl queda invalidado', async () => {
    const dir = makeDir()
    try {
      setReview(dir, { older: true })
      expect(await reviewIsCurrent('P-1', dir)).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('A-17: review con impl_hash vigente no depende del mtime', async () => {
    const dir = makeDir()
    try {
      const impl = join(dir, 'progress', 'P-1', 'impl.json')
      const hash = await hashFile(impl)
      const review = join(dir, 'progress', 'P-1', 'review.json')
      writeFileSync(review, JSON.stringify({ feature: 'P-1', approved: true, findings: [], impl_hash: hash }))
      const old = Date.now() / 1000 - 1000
      utimesSync(review, old, old)
      expect(await reviewIsCurrent('P-1', dir)).toBe(true)

      writeFileSync(impl, '{"files_modified":["src/other.js"]}')
      expect(await reviewIsCurrent('P-1', dir)).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('A-17: sync no reescribe impl.json si no hay archivos nuevos', async () => {
    const dir = makeDir()
    try {
      const impl = join(dir, 'progress', 'P-1', 'impl.json')
      const old = Date.now() / 1000 - 1000
      utimesSync(impl, old, old)
      const before = statSync(impl).mtimeMs
      const res = await syncImplFilesModified('P-1', dir)
      expect(res.added).toEqual([])
      expect(statSync(impl).mtimeMs).toBe(before)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('A-27: el estado en artifacts no invalida el review; un contrato nuevo sí', async () => {
    const dir = makeDir()
    try {
      const impl = join(dir, 'progress', 'P-1', 'impl.json')
      const base = {
        feature: 'P-1',
        files_modified: ['src/a.js'],
        tests: [{ name: 'AT-1', status: 'passed' }],
        notes: 'ok',
      }
      writeFileSync(impl, JSON.stringify(base))
      const review = join(dir, 'progress', 'P-1', 'review.json')
      const hash = createHash('sha256').update(JSON.stringify(base)).digest('hex')
      writeFileSync(review, JSON.stringify({ feature: 'P-1', approved: true, findings: [], impl_hash: hash }))
      const old = Date.now() / 1000 - 1000
      utimesSync(review, old, old)

      // El gate agrega estado/derivados a `artifacts`: no cambia la huella.
      writeFileSync(impl, JSON.stringify({
        ...base,
        artifacts: ['progress/P-1/review.json', 'progress/P-1/state.json', 'progress/P-1/qa_matrix.md'],
      }))
      expect(await reviewIsCurrent('P-1', dir)).toBe(true)

      // Un contrato nuevo bajo progress/ (ticket documental) sí invalida.
      writeFileSync(impl, JSON.stringify({
        ...base,
        files_modified: ['src/a.js', 'progress/P-1/specs/report.md'],
        artifacts: ['progress/P-1/review.json'],
      }))
      expect(await reviewIsCurrent('P-1', dir)).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('H4: scope_hash invalida solo cambios dentro del contenido revisado', async () => {
    const dir = makeDir()
    try {
      mkdirSync(join(dir, 'src'), { recursive: true })
      mkdirSync(join(dir, 'progress', 'P-1', 'specs'), { recursive: true })
      mkdirSync(join(dir, 'docs'), { recursive: true })
      writeFileSync(join(dir, 'src', 'a.js'), 'v1\n')
      writeFileSync(join(dir, 'progress', 'P-1', 'specs', 'requirements.md'), '# R\n- R1.1: THE SYSTEM SHALL a.\n')
      writeFileSync(join(dir, 'docs', 'architecture.md'), '# Arch\n')
      writeFileSync(join(dir, 'progress', 'P-1', 'qa_matrix.json'), '{"automated_tests":[]}')
      writeFileSync(join(dir, 'progress', 'P-1', 'impl.json'), JSON.stringify({
        feature: 'P-1', files_modified: ['src/a.js'], tests_run: [],
      }))
      const review = join(dir, 'progress', 'P-1', 'review.json')
      const scope = await reviewScopeHash('P-1', dir)
      writeFileSync(review, JSON.stringify({ feature: 'P-1', approved: true, findings: [], scope_hash: scope }))
      expect(await reviewIsCurrent('P-1', dir)).toBe(true)

      writeFileSync(join(dir, 'docs', 'other.md'), 'fuera de alcance\n')
      expect(await reviewIsCurrent('P-1', dir)).toBe(true)

      writeFileSync(join(dir, 'src', 'a.js'), 'v2\n')
      expect(await reviewIsCurrent('P-1', dir)).toBe(false)

      writeFileSync(join(dir, 'src', 'a.js'), 'v1\n')
      writeFileSync(join(dir, 'progress', 'P-1', 'specs', 'requirements.md'), '# R\n- R1.1: THE SYSTEM SHALL b.\n')
      expect(await reviewIsCurrent('P-1', dir)).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('cambiar solo tests_run/gates no cambia el scope_hash', async () => {
    const dir = makeDir()
    try {
      mkdirSync(join(dir, 'src'), { recursive: true })
      writeFileSync(join(dir, 'src', 'a.js'), 'v1\n')
      const impl = join(dir, 'progress', 'P-1', 'impl.json')
      const first = {
        feature: 'P-1',
        files_modified: ['src/a.js'],
        tests_run: [{ name: 'AT-1', status: 'passed', jira_test_case_id: 'TC-1' }],
        gates: [{ name: 'build', command: 'npm run build', status: 'passed' }],
      }
      writeFileSync(impl, JSON.stringify(first))
      const before = await reviewScopeHash('P-1', dir)
      writeFileSync(impl, JSON.stringify({
        ...first,
        tests_run: [],
        gates: [{ name: 'build', command: 'npm run build', status: 'failed' }],
      }))
      expect(await reviewScopeHash('P-1', dir)).toBe(before)

      writeFileSync(join(dir, 'src', 'a.js'), 'v2\n')
      expect(await reviewScopeHash('P-1', dir)).not.toBe(before)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('arch_impact:false saca docs/architecture.md del scope; true lo incluye', async () => {
    const dir = makeDir()
    try {
      mkdirSync(join(dir, 'src'), { recursive: true })
      mkdirSync(join(dir, 'docs'), { recursive: true })
      writeFileSync(join(dir, 'src', 'a.js'), 'v1\n')
      writeFileSync(join(dir, 'docs', 'architecture.md'), '# Arch v1\n')
      writeFileSync(join(dir, 'progress', 'P-1', 'discovery.json'), JSON.stringify({
        feature: 'P-1', arch_impact: false, arch_signals: [],
      }))

      const withoutArch = await reviewScopeHash('P-1', dir)
      writeFileSync(join(dir, 'docs', 'architecture.md'), '# Arch v2\n')
      expect(await reviewScopeHash('P-1', dir)).toBe(withoutArch)

      writeFileSync(join(dir, 'progress', 'P-1', 'discovery.json'), JSON.stringify({
        feature: 'P-1', arch_impact: true, arch_signals: ['DA-1'],
      }))
      const withArch = await reviewScopeHash('P-1', dir)
      writeFileSync(join(dir, 'docs', 'architecture.md'), '# Arch v3\n')
      expect(await reviewScopeHash('P-1', dir)).not.toBe(withArch)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('review no aprobado no es vigente', async () => {
    const dir = makeDir()
    try {
      setReview(dir, { approved: false })
      expect(await reviewIsCurrent('P-1', dir)).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
