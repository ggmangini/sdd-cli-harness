import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { consolidateCoreReview, parseCoreReviewBlock } from '../../src/gates/coreReview.js'
import { readTicketState } from '../../src/state/ticketState.js'

function makeDir() {
  const dir = mkdtempSync(join(tmpdir(), 'harness-core-review-'))
  mkdirSync(join(dir, 'progress', 'P-1'), { recursive: true })
  return dir
}

function writeJson(dir, name, value) {
  writeFileSync(join(dir, 'progress', 'P-1', name), JSON.stringify(value, null, 2), 'utf8')
}

describe('core review', () => {
  test('parsea el bloque harness:core-review', () => {
    const parsed = parseCoreReviewBlock(`
<!-- harness:core-review
{ "candidates": [{ "capability": "x", "action": "new" }] }
-->
`)
    expect(parsed.found).toBe(true)
    expect(parsed.candidates).toHaveLength(1)
    expect(parsed.error).toBeNull()
    expect(parseCoreReviewBlock('<!-- harness:core-review { mal -->').error).toContain('inválido')
  })

  test('sin candidatos deja summary y status complete', async () => {
    const dir = makeDir()
    try {
      const { review } = await consolidateCoreReview('P-1', { gate: 'docs' }, dir)
      expect(review.status).toBe('complete')
      expect(review.summary.reason).toContain('sin candidatos')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('discovery propone y arquitecto decide update', async () => {
    const dir = makeDir()
    try {
      writeJson(dir, 'discovery.json', {
        feature: 'P-1',
        core_candidates: [{ capability: 'metadata installable', classification: 'reusable_base' }],
      })
      writeFileSync(join(dir, 'progress', 'P-1', 'arch_diff.md'), `
<!-- harness:core-review
{ "candidates": [{
  "id": "cc-metadata",
  "capability": "metadata installable",
  "classification": "reusable_base",
  "status": "confirmed",
  "action": "update",
  "decided_by": "arquitecto",
  "reason": "existe v1",
  "evidence": ["core show:metadata"],
  "artifact": "progress/P-1/core/metadata.core.md"
}] }
-->
`, 'utf8')
      const { review } = await consolidateCoreReview('P-1', { gate: 'docs' }, dir)
      const candidate = review.candidates.find(item => item.id === 'cc-metadata')
      expect(candidate.decided_by).toBe('arquitecto')
      expect(candidate.action).toBe('update')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('conflicto entre arquitecto y programador queda pending', async () => {
    const dir = makeDir()
    try {
      writeFileSync(join(dir, 'progress', 'P-1', 'arch_diff.md'), `
<!-- harness:core-review
{ "candidates": [{
  "id": "cc-x", "capability": "x", "classification": "reusable_base",
  "status": "confirmed", "action": "update", "decided_by": "arquitecto",
  "reason": "existe", "evidence": ["core show:x"],
  "artifact": "progress/P-1/core/x.core.md"
}] }
-->
`, 'utf8')
      writeJson(dir, 'impl.json', {
        feature: 'P-1', files_modified: ['src/a.js'], tests_run: [],
        core_candidates: [{
          id: 'cc-x', capability: 'x', classification: 'reusable_base',
          status: 'confirmed', action: 'new', decided_by: 'programador',
          reason: 'no cubre', evidence: ['impl:src/a.js'],
          artifact: 'progress/P-1/core/x.core.md',
        }],
      })
      const { review } = await consolidateCoreReview('P-1', { gate: 'tests' }, dir)
      expect(review.status).toBe('pending')
      expect(review.conflicts).toHaveLength(1)
      const state = await readTicketState('P-1', dir)
      expect(state.core_review.conflicts).toHaveLength(1)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('confirm de QA sobre new del arquitecto no es conflicto (CLI-34-10)', async () => {
    const dir = makeDir()
    try {
      writeFileSync(join(dir, 'progress', 'P-1', 'arch_diff.md'), `
<!-- harness:core-review
{ "candidates": [{
  "id": "cc-x", "capability": "x", "classification": "reusable_base",
  "status": "confirmed", "action": "new", "decided_by": "arquitecto",
  "reason": "patrón reutilizable", "evidence": ["arch_diff"],
  "artifact": "progress/P-1/core/x.core.md"
}] }
-->
`, 'utf8')
      writeJson(dir, 'qa_matrix.json', {
        feature: 'P-1', automated_tests: [],
        core_candidates: [{
          id: 'cc-x', capability: 'x', classification: 'reusable_base',
          status: 'confirmed', action: 'confirm', decided_by: 'qa',
          reason: 'confirma el nodo registrado por arquitecto',
          evidence: ['qa_matrix checks'],
          artifact: 'progress/P-1/core/x.core.md',
        }],
      })
      const { review } = await consolidateCoreReview('P-1', { gate: 'tests' }, dir)
      expect(review.status).toBe('complete')
      expect(review.conflicts).toEqual([])
      expect(review.candidates[0].action).toBe('new')
      expect(review.candidates[0].evidence).toEqual(expect.arrayContaining(['arch_diff', 'qa_matrix checks']))
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('no_aplica sigue siendo conflicto con new de otra autoridad', async () => {
    const dir = makeDir()
    try {
      writeFileSync(join(dir, 'progress', 'P-1', 'arch_diff.md'), `
<!-- harness:core-review
{ "candidates": [{
  "id": "cc-x", "capability": "x", "classification": "business_content",
  "status": "confirmed", "action": "no_aplica", "decided_by": "arquitecto",
  "reason": "negocio", "evidence": ["arch_diff"]
}] }
-->
`, 'utf8')
      writeJson(dir, 'qa_matrix.json', {
        feature: 'P-1', automated_tests: [],
        core_candidates: [{
          id: 'cc-x', capability: 'x', classification: 'reusable_base',
          status: 'confirmed', action: 'new', decided_by: 'qa',
          reason: 'reusable', evidence: ['qa_matrix checks'],
          artifact: 'progress/P-1/core/x.core.md',
        }],
      })
      const { review } = await consolidateCoreReview('P-1', { gate: 'tests' }, dir)
      expect(review.conflicts).toHaveLength(1)
      expect(review.status).toBe('pending')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('supersedes resuelve el reemplazo', async () => {
    const dir = makeDir()
    try {
      writeFileSync(join(dir, 'progress', 'P-1', 'arch_diff.md'), `
<!-- harness:core-review
{ "candidates": [{
  "id": "cc-x", "capability": "x", "classification": "business_content",
  "status": "confirmed", "action": "no_aplica", "decided_by": "arquitecto",
  "reason": "negocio"
}] }
-->
`, 'utf8')
      writeJson(dir, 'impl.json', {
        feature: 'P-1', files_modified: ['src/a.js'], tests_run: [],
        core_candidates: [{
          id: 'cc-x', capability: 'x', classification: 'reusable_base',
          status: 'confirmed', action: 'new', decided_by: 'programador',
          reason: 'es reutilizable', evidence: ['impl:src/a.js'],
          artifact: 'progress/P-1/core/x.core.md',
          supersedes: ['cc-x'],
        }],
      })
      const { review } = await consolidateCoreReview('P-1', { gate: 'tests' }, dir)
      expect(review.status).toBe('complete')
      expect(review.conflicts).toHaveLength(0)
      expect(review.candidates[0].action).toBe('new')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
