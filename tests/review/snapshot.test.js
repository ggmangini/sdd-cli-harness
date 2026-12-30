import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { reviewIsCurrent } from '../../src/commands/approve.js'
import { writeReviewSnapshot, readReviewSnapshot } from '../../src/review/snapshot.js'

function makeDir() {
  const dir = mkdtempSync(join(tmpdir(), 'harness-review-snapshot-'))
  mkdirSync(join(dir, 'progress', 'P-1', 'specs'), { recursive: true })
  mkdirSync(join(dir, 'src'), { recursive: true })
  mkdirSync(join(dir, 'docs'), { recursive: true })
  writeFileSync(join(dir, 'src', 'a.js'), 'v1\n')
  writeFileSync(join(dir, 'progress', 'P-1', 'impl.json'), JSON.stringify({
    feature: 'P-1', files_modified: ['src/a.js'], tests_run: [],
  }))
  writeFileSync(join(dir, 'progress', 'P-1', 'specs', 'requirements.md'), '# R\n- R1.1: THE SYSTEM SHALL a.\n')
  writeFileSync(join(dir, 'docs', 'architecture.md'), '# Arch\n')
  writeFileSync(join(dir, 'progress', 'P-1', 'qa_matrix.json'), '{"automated_tests":[]}')
  return dir
}

describe('review snapshot', () => {
  test('un review sin hashes nace vigente si el contenido coincide con el snapshot', async () => {
    const dir = makeDir()
    try {
      const snapshot = await writeReviewSnapshot('P-1', dir)
      expect(snapshot.scope_hash).toBeTruthy()
      expect((await readReviewSnapshot('P-1', dir)).scope_hash).toBe(snapshot.scope_hash)
      writeFileSync(join(dir, 'progress', 'P-1', 'review.json'), JSON.stringify({
        feature: 'P-1', approved: true, findings: [],
      }))
      expect(await reviewIsCurrent('P-1', dir)).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('si el contenido cambia después del snapshot, el review no es vigente', async () => {
    const dir = makeDir()
    try {
      await writeReviewSnapshot('P-1', dir)
      writeFileSync(join(dir, 'progress', 'P-1', 'review.json'), JSON.stringify({
        feature: 'P-1', approved: true, findings: [],
      }))
      writeFileSync(join(dir, 'src', 'a.js'), 'v2\n')
      expect(await reviewIsCurrent('P-1', dir)).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('CLI-2: cambiar sólo evidencia (tests_run/gates/open_questions/artifacts) no invalida el review', async () => {
    const dir = makeDir()
    try {
      await writeReviewSnapshot('P-1', dir)
      writeFileSync(join(dir, 'progress', 'P-1', 'review.json'), JSON.stringify({
        feature: 'P-1', approved: true, findings: [],
      }))
      const implFile = join(dir, 'progress', 'P-1', 'impl.json')
      writeFileSync(implFile, JSON.stringify({
        feature: 'P-1',
        files_modified: ['src/a.js'],
        tests_run: [{ name: 'AT-1', status: 'failed' }],
        gates: [{ command: 'npm test', status: 'failed' }],
        open_questions: [{ id: 'Q1' }],
        artifacts: ['progress/P-1/out.log'],
      }))
      expect(await reviewIsCurrent('P-1', dir)).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('CLI-4: cambiar solo notas de arch_diff.md no invalida el review (scope v2)', async () => {
    const dir = makeDir()
    try {
      const arch = join(dir, 'progress', 'P-1', 'arch_diff.md')
      writeFileSync(arch, '# Arch Diff\nnota vieja\n')
      writeFileSync(join(dir, 'progress', 'P-1', 'impl.json'), JSON.stringify({
        feature: 'P-1', files_modified: ['src/a.js', 'progress/P-1/arch_diff.md'], tests_run: [],
      }))
      const snapshot = await writeReviewSnapshot('P-1', dir)
      expect(snapshot.review_scope_version).toBe(2)
      writeFileSync(join(dir, 'progress', 'P-1', 'review.json'), JSON.stringify({
        feature: 'P-1', approved: true, findings: [],
      }))
      expect(await reviewIsCurrent('P-1', dir)).toBe(true)
      writeFileSync(arch, '# Arch Diff\nnota actualizada de higiene\n')
      expect(await reviewIsCurrent('P-1', dir)).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('CLI-2: cambiar un archivo de producto como playwright.config.ts sí invalida el review', async () => {
    const dir = makeDir()
    try {
      writeFileSync(join(dir, 'playwright.config.ts'), "testMatch: []\n")
      writeFileSync(join(dir, 'progress', 'P-1', 'impl.json'), JSON.stringify({
        feature: 'P-1',
        files_modified: ['src/a.js', 'playwright.config.ts'],
        tests_run: [],
      }))
      await writeReviewSnapshot('P-1', dir)
      writeFileSync(join(dir, 'progress', 'P-1', 'review.json'), JSON.stringify({
        feature: 'P-1', approved: true, findings: [],
      }))
      expect(await reviewIsCurrent('P-1', dir)).toBe(true)
      writeFileSync(join(dir, 'playwright.config.ts'), "testMatch: ['progress/P-1/playwright/**/*.spec.ts']\n")
      expect(await reviewIsCurrent('P-1', dir)).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
