import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { syncImplFilesModified, classifyTicketArtifact } from '../../src/state/progress.js'

describe('syncImplFilesModified (rol contrato/estado)', () => {
  test('clasifica por identidad, no por ruta', () => {
    expect(classifyTicketArtifact('specs/requirements.md')).toBe('contract')
    expect(classifyTicketArtifact('qa_matrix.json')).toBe('contract')
    expect(classifyTicketArtifact('arch_diff.md')).toBe('artifact')
    expect(classifyTicketArtifact('state.json')).toBe('state')
    expect(classifyTicketArtifact('review.json')).toBe('state')
    expect(classifyTicketArtifact('qa_matrix.md')).toBe('derived')
    expect(classifyTicketArtifact('discovery.md')).toBe('evidence')
    expect(classifyTicketArtifact('fails/AT-1.md')).toBe('evidence')
    expect(classifyTicketArtifact('fails/AT-1.json')).toBe('state')
    expect(classifyTicketArtifact('fails/AT-1.draft.json')).toBe('state')
    expect(classifyTicketArtifact('roast.md')).toBe('evidence')
    expect(classifyTicketArtifact('gate2_run1.log')).toBe('artifact')
    expect(classifyTicketArtifact('evidence/verify-runs.md')).toBe('artifact')
    expect(classifyTicketArtifact('playwright/matrix.spec.ts')).toBe('artifact')
  })

  test('mueve estado/derivados a artifacts y conserva el contrato en files_modified', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sync-impl-'))
    try {
      const t = join(dir, 'progress', 'P-1')
      mkdirSync(join(t, 'specs'), { recursive: true })
      writeFileSync(join(t, 'impl.json'), JSON.stringify({
        feature: 'P-1',
        files_modified: ['src/a.js', 'progress/P-1/review.json'],
        tests: [],
      }))
      writeFileSync(join(t, 'specs', 'requirements.md'), '# R\n')
      writeFileSync(join(t, 'qa_matrix.json'), '{}')
      writeFileSync(join(t, 'arch_diff.md'), '# Arch diff\n')
      writeFileSync(join(t, 'qa_matrix.md'), '# QA\n')
      writeFileSync(join(t, 'state.json'), '{}')
      writeFileSync(join(t, 'discovery.md'), '# D\n')
      mkdirSync(join(t, 'evidence'), { recursive: true })
      writeFileSync(join(t, 'evidence', 'verify-runs.md'), '# V\n')
      writeFileSync(join(t, 'gate2_run1.log'), 'log\n')

      const res = await syncImplFilesModified('P-1', dir)
      expect(res).not.toBeNull()
      const impl = JSON.parse(readFileSync(join(t, 'impl.json'), 'utf8'))
      expect(impl.files_modified).toEqual([
        'progress/P-1/qa_matrix.json',
        'progress/P-1/specs/requirements.md',
        'src/a.js',
      ])
      expect(impl.artifacts).toEqual([
        'progress/P-1/arch_diff.md',
        'progress/P-1/discovery.md',
        'progress/P-1/evidence/verify-runs.md',
        'progress/P-1/gate2_run1.log',
        'progress/P-1/qa_matrix.md',
        'progress/P-1/review.json',
        'progress/P-1/state.json',
      ])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
