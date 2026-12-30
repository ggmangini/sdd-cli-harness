import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  findingPaths,
  reviewScopePaths,
  reviewScopeIssues,
} from '../../src/qa/reviewFindings.js'
import { reviewScopeEntries, implProductContract } from '../../src/qa/reviewScope.js'

const impl = {
  files_modified: ['docs/cli-criteria.md', 'src/app/feature.js'],
}

describe('review scope', () => {
  test('CLI-2: implProductContract excluye evidencia y conserva el contrato de producto', () => {
    const contract = implProductContract({
      feature: 'P-1', files_modified: ['src/a.js'], status: 'complete',
      tests_run: [{}], gates: [{}], artifacts: [], open_questions: [],
    })
    expect(contract).toEqual({ feature: 'P-1', files_modified: ['src/a.js'], status: 'complete' })
  })

  test('extrae paths de evidence/description sin URLs', () => {
    expect(findingPaths({
      evidence: 'src/app/feature.js:12',
      description: 'ver https://ejemplo/docs/x.md',
    })).toEqual(['src/app/feature.js'])
  })

  test('el scope incluye files_modified, specs y arquitectura', () => {
    const scope = reviewScopePaths('P-1', impl)
    expect(scope).toContain('docs/cli-criteria.md')
    expect(scope).toContain('progress/P-1/')
    expect(scope).toContain('docs/architecture.md')
  })

  test('blocking sobre código interno del CLI queda fuera de alcance', () => {
    const review = {
      approved: false,
      findings: [{
        id: 'F-4',
        severity: 'blocking',
        evidence: 'src/qa/impact.js',
        description: 'el impacto del CLI no considera...',
      }],
    }
    const issues = reviewScopeIssues(review, { featureId: 'P-1', impl })
    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain('src/qa/impact.js')
  })

  test('blocking sobre un archivo del ticket, specs o una DA es válido', () => {
    const base = { approved: false }
    expect(reviewScopeIssues({
      ...base,
      findings: [{ severity: 'blocking', evidence: 'docs/cli-criteria.md:4' }],
    }, { featureId: 'P-1', impl })).toEqual([])
    expect(reviewScopeIssues({
      ...base,
      findings: [{ severity: 'blocking', evidence: 'progress/P-1/specs/requirements.md' }],
    }, { featureId: 'P-1', impl })).toEqual([])
    expect(reviewScopeIssues({
      ...base,
      findings: [{
        severity: 'blocking',
        requirement: 'R1.2',
        evidence: 'src/qa/impact.js',
      }],
    }, { featureId: 'P-1', impl })).toEqual([])
  })

  test('un risk fuera de alcance no se bloquea', () => {
    expect(reviewScopeIssues({
      approved: true,
      findings: [{
        severity: 'risk',
        evidence: 'src/qa/impact.js',
      }],
    }, { featureId: 'P-1', impl })).toEqual([])
  })

  test('cambiar el comando de un check no cambia el scope; cambiar covers sí', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-review-scope-'))
    try {
      mkdirSync(join(dir, 'progress', 'P-1'), { recursive: true })
      const matrix = {
        automated_tests: [{
          name: 'AT-1',
          artifact: 'src/a.js',
          covers: ['R1.1'],
          check: `node -e "0"`,
        }],
        manual_tests: [],
      }
      const file = join(dir, 'progress', 'P-1', 'qa_matrix.json')
      const options = { impl: { files_modified: [] } }
      writeFileSync(file, JSON.stringify(matrix), 'utf8')
      const before = await reviewScopeEntries('P-1', dir, options)

      matrix.automated_tests[0].check = `node -e "1"`
      writeFileSync(file, JSON.stringify(matrix), 'utf8')
      const same = await reviewScopeEntries('P-1', dir, options)
      expect(same).toEqual(before)

      matrix.automated_tests[0].covers = ['R1.2']
      writeFileSync(file, JSON.stringify(matrix), 'utf8')
      const changed = await reviewScopeEntries('P-1', dir, options)
      expect(changed).not.toEqual(before)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('qa_matrix.json en files_modified usa qa_matrix#coverage, no el archivo', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-review-scope-'))
    try {
      mkdirSync(join(dir, 'progress', 'P-1'), { recursive: true })
      const matrix = {
        automated_tests: [{
          name: 'AT-1', artifact: 'src/a.js', covers: ['R1.1'],
          result: 'El estado queda persistido', result_kind: 'state',
          checks: [{ command: 'node -e "0"', kind: 'action' }],
        }],
        manual_tests: [],
      }
      const file = join(dir, 'progress', 'P-1', 'qa_matrix.json')
      const options = { impl: { files_modified: ['progress/P-1/qa_matrix.json'] } }
      writeFileSync(file, JSON.stringify(matrix), 'utf8')
      const before = await reviewScopeEntries('P-1', dir, options)
      expect(before.map(entry => entry.path)).toContain('progress/P-1/qa_matrix#coverage')
      expect(before.map(entry => entry.path)).not.toContain('progress/P-1/qa_matrix.json')

      matrix.automated_tests[0].checks[0].command = 'node -e "1"'
      writeFileSync(file, JSON.stringify(matrix), 'utf8')
      const same = await reviewScopeEntries('P-1', dir, options)
      expect(same).toEqual(before)

      matrix.automated_tests[0].result = 'Otro resultado'
      matrix.automated_tests[0].result_threshold = '0 critical/high'
      matrix.automated_tests[0].source = ['R9.9']
      writeFileSync(file, JSON.stringify(matrix), 'utf8')
      const sameResult = await reviewScopeEntries('P-1', dir, options)
      expect(sameResult).toEqual(before)

      matrix.automated_tests[0].covers = ['R1.2']
      writeFileSync(file, JSON.stringify(matrix), 'utf8')
      const changed = await reviewScopeEntries('P-1', dir, options)
      expect(changed).not.toEqual(before)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('docs declarados en doc_impact no entran en el scope de código (CLI-34-07)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-review-scope-docs-'))
    try {
      mkdirSync(join(dir, 'progress', 'P-1'), { recursive: true })
      mkdirSync(join(dir, 'docs'), { recursive: true })
      writeFileSync(join(dir, 'docs', 'lecciones.md'), 'v1\n')
      writeFileSync(join(dir, 'progress', 'P-1', 'review.json'), JSON.stringify({
        approved: true,
        findings: [],
        doc_impact: { status: 'handoff', docs: [{ path: 'docs/lecciones.md', owner: 'leader', reason: 'x' }] },
      }))
      const options = { impl: { files_modified: [] } }
      const before = await reviewScopeEntries('P-1', dir, options)
      writeFileSync(join(dir, 'docs', 'lecciones.md'), 'v2\n')
      const after = await reviewScopeEntries('P-1', dir, options)
      expect(after).toEqual(before)
      expect(after.map(entry => entry.path)).not.toContain('docs/lecciones.md')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('CLI-4: arch_diff.md no entra al scope v2; cambio en sus notas no invalida review', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-review-scope-arch-'))
    try {
      mkdirSync(join(dir, 'progress', 'P-1'), { recursive: true })
      const arch = join(dir, 'progress', 'P-1', 'arch_diff.md')
      writeFileSync(arch, '# Arch\nnota 1\n', 'utf8')
      const options = { impl: { files_modified: ['progress/P-1/arch_diff.md'] } }

      const before = await reviewScopeEntries('P-1', dir, options)
      expect(before.map(entry => entry.path)).not.toContain('progress/P-1/arch_diff.md')
      writeFileSync(arch, '# Arch\nnota 2\n', 'utf8')
      const after = await reviewScopeEntries('P-1', dir, options)
      expect(after).toEqual(before)

      const legacyBefore = await reviewScopeEntries('P-1', dir, { ...options, legacy: true })
      expect(legacyBefore.map(entry => entry.path)).toContain('progress/P-1/arch_diff.md')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
