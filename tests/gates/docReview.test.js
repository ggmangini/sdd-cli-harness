import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { consolidateDocReview, evaluateDocReview, parseDocImpactBlock, resolveDocFinding } from '../../src/gates/docReview.js'

function makeDir() {
  const dir = mkdtempSync(join(tmpdir(), 'harness-doc-review-'))
  mkdirSync(join(dir, 'progress', 'P-1'), { recursive: true })
  return dir
}

function writeJson(dir, name, value) {
  writeFileSync(join(dir, 'progress', 'P-1', name), JSON.stringify(value, null, 2), 'utf8')
}

const harness = {
  project: {
    doc_contracts: {
      'docs/runbook.md': { maintainer: 'leader', readers: ['leader'] },
    },
  },
}

describe('doc review', () => {
  test('parsea el bloque harness:doc-impact', () => {
    const parsed = parseDocImpactBlock(`
<!-- harness:doc-impact
{ "impacts": [{ "status": "handoff", "docs": [{ "path": "docs/runbook.md", "owner": "leader" }] }] }
-->
`)
    expect(parsed.found).toBe(true)
    expect(parsed.impacts).toHaveLength(1)
    expect(parseDocImpactBlock('<!-- harness:doc-impact { mal -->').error).toContain('inválido')
  })

  test('handoff válido deja doc_review complete', async () => {
    const dir = makeDir()
    try {
      writeJson(dir, 'discovery.json', {
        feature: 'P-1',
        doc_impact: {
          status: 'handoff',
          docs: [{ path: 'docs/runbook.md', owner: 'leader', reason: 'nuevo prerequisito' }],
        },
      })
      const { review, errors } = await consolidateDocReview('P-1', { gate: 'docs' }, dir, harness)
      expect(errors).toEqual([])
      expect(review.status).toBe('complete')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('handoff a owner incorrecto falla', async () => {
    const dir = makeDir()
    try {
      writeJson(dir, 'discovery.json', {
        feature: 'P-1',
        doc_impact: {
          status: 'handoff',
          docs: [{ path: 'docs/runbook.md', owner: 'qa', reason: 'x' }],
        },
      })
      const { errors } = await consolidateDocReview('P-1', { gate: 'docs' }, dir, harness)
      expect(errors.join(' ')).toContain('maintainer es leader')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('finding object=docs resuelto con evidencia no reabre doc_review', async () => {
    const dir = makeDir()
    try {
      writeJson(dir, 'review.json', {
        feature: 'P-1', approved: true,
        findings: [{
          id: 'F-DOC', severity: 'risk', object: 'docs',
          description: 'runbook viejo', evidence: 'docs/runbook.md',
        }],
      })
      const before = await evaluateDocReview('P-1', {
        gate: 'tests', mode: 'required', final: true, cwd: dir, harness,
      })
      expect(before.pending).toBe(true)
      await expect(resolveDocFinding('P-1', 'F-DOC', {}, dir)).rejects.toThrow(/evidence/)
      const resolved = await resolveDocFinding('P-1', 'F-DOC', {
        evidence: 'docs/runbook.md actualizado y verificado', by: 'leader',
      }, dir)
      expect(resolved.resolutions).toBe(1)
      const after = await evaluateDocReview('P-1', {
        gate: 'tests', mode: 'required', final: true, cwd: dir, harness,
      })
      expect(after.pending).toBe(false)
      expect(after.errors).toEqual([])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('finding object=docs queda open y Gate 2 required falla', async () => {
    const dir = makeDir()
    try {
      writeJson(dir, 'review.json', {
        feature: 'P-1', approved: true,
        findings: [{
          severity: 'risk', object: 'docs',
          description: 'runbook viejo', evidence: 'docs/runbook.md',
        }],
      })
      const result = await evaluateDocReview('P-1', {
        gate: 'tests', mode: 'required', final: true, cwd: dir, harness,
      })
      expect(result.pending).toBe(true)
      expect(result.errors.join(' ')).toContain('doc_review')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('CLI-3: impacts obsoletos se reconcilian y no quedan open colgados', async () => {
    const dir = makeDir()
    try {
      writeJson(dir, 'discovery.json', {
        feature: 'P-1',
        doc_impact: {
          status: 'open',
          docs: [{ path: 'docs/runbook.md', owner: 'leader', reason: 'nota vieja' }],
        },
      })
      const before = await consolidateDocReview('P-1', { gate: 'tests' }, dir, harness)
      expect(before.review.status).toBe('pending')
      expect(before.review.impacts.some(impact => impact.status === 'open')).toBe(true)

      // El owner actualizó el doc y discovery ahora declara updated: el impact
      // viejo debe desaparecer del conjunto vigente.
      writeJson(dir, 'discovery.json', {
        feature: 'P-1',
        doc_impact: { status: 'updated', docs: [{ path: 'docs/runbook.md', owner: 'leader', reason: 'doc actualizado' }] },
      })
      const after = await consolidateDocReview('P-1', { gate: 'tests' }, dir, harness)
      expect(after.review.status).toBe('complete')
      expect(after.review.impacts.filter(impact => impact.status === 'open')).toEqual([])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('PR-10: finding de higiene/informational no abre doc_review', async () => {
    const dir = makeDir()
    try {
      writeJson(dir, 'review.json', {
        feature: 'P-1', approved: true,
        findings: [
          {
            severity: 'risk', object: 'docs', impact: 'informational',
            description: 'nota vieja en qa_matrix.md', evidence: 'progress/P-1/qa_matrix.json',
          },
          {
            severity: 'risk', object: 'tooling', impact: 'informational',
            description: 'arch_diff con nota superada', evidence: 'progress/P-1/arch_diff.md',
          },
        ],
      })
      const result = await evaluateDocReview('P-1', {
        gate: 'tests', mode: 'required', final: true, cwd: dir, harness,
      })
      expect(result.pending).toBe(false)
      expect(result.errors).toEqual([])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
