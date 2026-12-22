import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { buildTestFingerprints, resolveTestInputs } from '../../src/qa/checkInputHash.js'

function makeDir() {
  const dir = mkdtempSync(join(tmpdir(), 'harness-check-hash-'))
  mkdirSync(join(dir, 'progress', 'P-1', 'specs'), { recursive: true })
  mkdirSync(join(dir, 'docs'), { recursive: true })
  mkdirSync(join(dir, 'db'), { recursive: true })
  writeFileSync(join(dir, 'progress', 'P-1', 'specs', 'requirements.md'),
    '# R\n- R1: THE SYSTEM SHALL uno.\n- R2: THE SYSTEM SHALL dos.\n')
  writeFileSync(join(dir, 'progress', 'P-1', 'specs', 'tasks.md'),
    '- [ ] T1: uno (traza: R1)\n- [ ] T2: dos (traza: R2)\n')
  writeFileSync(join(dir, 'docs', 'architecture.md'),
    '## DA-001\nuno\n## DA-002\ndos\n')
  writeFileSync(join(dir, 'db', '001.sql'), 'select 1;\n')
  return dir
}

function matrix() {
  return {
    automated_tests: [
      { name: 'AT-R1', expected: 'ok', covers: ['R1'], inputs: { files: ['db/001.sql'] } },
      { name: 'AT-R2', expected: 'ok', covers: ['R2'] },
    ],
    manual_tests: [],
  }
}

describe('fingerprint por check/TC', () => {
  test('cambiar R2 no invalida el TC de R1', async () => {
    const dir = makeDir()
    try {
      const before = await buildTestFingerprints(matrix(), 'P-1', dir)
      writeFileSync(join(dir, 'progress', 'P-1', 'specs', 'requirements.md'),
        '# R\n- R1: THE SYSTEM SHALL uno.\n- R2: THE SYSTEM SHALL dos, cambiado.\n')
      const after = await buildTestFingerprints(matrix(), 'P-1', dir)
      expect(after.get('AT-R1')).toBe(before.get('AT-R1'))
      expect(after.get('AT-R2')).not.toBe(before.get('AT-R2'))
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('cambiar un TC no invalida otro TC', async () => {
    const dir = makeDir()
    try {
      const before = await buildTestFingerprints(matrix(), 'P-1', dir)
      const changed = matrix()
      changed.automated_tests[0].expected = 'otro'
      const after = await buildTestFingerprints(changed, 'P-1', dir)
      expect(after.get('AT-R1')).not.toBe(before.get('AT-R1'))
      expect(after.get('AT-R2')).toBe(before.get('AT-R2'))
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('cambiar un input declarado invalida solo ese check', async () => {
    const dir = makeDir()
    try {
      const before = await buildTestFingerprints(matrix(), 'P-1', dir)
      writeFileSync(join(dir, 'db', '001.sql'), 'select 2;\n')
      const after = await buildTestFingerprints(matrix(), 'P-1', dir)
      expect(after.get('AT-R1')).not.toBe(before.get('AT-R1'))
      expect(after.get('AT-R2')).toBe(before.get('AT-R2'))
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('cambiar un doc no declarado no invalida nada', async () => {
    const dir = makeDir()
    try {
      const before = await buildTestFingerprints(matrix(), 'P-1', dir)
      writeFileSync(join(dir, 'docs', 'unrelated.md'), 'otro\n')
      const after = await buildTestFingerprints(matrix(), 'P-1', dir)
      expect(after.get('AT-R1')).toBe(before.get('AT-R1'))
      expect(after.get('AT-R2')).toBe(before.get('AT-R2'))
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('resolveTestInputs deriva artifact y cae a files_modified', () => {
    expect(resolveTestInputs({ artifact: 'src/a.js' })).toEqual(['src/a.js'])
    expect(resolveTestInputs({ artifact: 'src/' })).toEqual(['src', 'src/**'])
    expect(resolveTestInputs({ artifact: 'endpoint POST /api/x' }, {
      impl: { files_modified: ['src/a.js'] },
    })).toEqual(['src/a.js'])
    expect(resolveTestInputs({ artifact: 'flow conversion Lead->Opportunity' }, {
      impl: { files_modified: [
        'src/a.js', 'docs/lecciones.md', 'progress/P-1/qa_matrix.json', 'progress/P-1/impl.json', 'feature_list.json',
      ] },
    })).toEqual(['src/a.js'])
    expect(resolveTestInputs({ inputs: { env: ['TOKEN'] } }, {
      impl: { files_modified: ['src/a.js'] },
    })).toEqual([])
  })

  test('CLI-34-06: cambiar qa_matrix no invalida tests live sin inputs explícitos', async () => {
    const dir = makeDir()
    try {
      mkdirSync(join(dir, 'src'), { recursive: true })
      writeFileSync(join(dir, 'src', 'a.js'), 'export const a = 1\n')
      writeFileSync(join(dir, 'progress', 'P-1', 'qa_matrix.json'), '{}')
      writeFileSync(join(dir, 'progress', 'P-1', 'impl.json'), JSON.stringify({
        feature: 'P-1',
        files_modified: ['src/a.js', 'progress/P-1/qa_matrix.json'],
      }))
      const live = {
        automated_tests: [
          { name: 'AT-LIVE-1', artifact: 'flow conversion Lead->Opportunity', covers: ['R1'], type: 'live-api' },
          { name: 'AT-LIVE-2', artifact: 'flow volume GET', covers: ['R2'], type: 'live-api' },
        ],
        manual_tests: [],
      }
      const before = await buildTestFingerprints(live, 'P-1', dir)
      writeFileSync(join(dir, 'progress', 'P-1', 'qa_matrix.json'), '{"changed":true}')
      const sameMatrix = structuredClone(live)
      const afterMatrix = await buildTestFingerprints(sameMatrix, 'P-1', dir)
      expect(afterMatrix.get('AT-LIVE-1')).toBe(before.get('AT-LIVE-1'))
      expect(afterMatrix.get('AT-LIVE-2')).toBe(before.get('AT-LIVE-2'))

      const changedTest = structuredClone(live)
      changedTest.automated_tests[0].description = 'otro umbral'
      const afterTest = await buildTestFingerprints(changedTest, 'P-1', dir)
      expect(afterTest.get('AT-LIVE-1')).not.toBe(before.get('AT-LIVE-1'))
      expect(afterTest.get('AT-LIVE-2')).toBe(before.get('AT-LIVE-2'))
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('un artifact sin inputs invalida solo el TC afectado', async () => {
    const dir = makeDir()
    try {
      mkdirSync(join(dir, 'src'), { recursive: true })
      writeFileSync(join(dir, 'src', 'a.js'), 'export const a = 1\n')
      writeFileSync(join(dir, 'progress', 'P-1', 'impl.json'), JSON.stringify({
        feature: 'P-1', files_modified: ['src/a.js'],
      }))
      const withArtifact = {
        automated_tests: [
          { name: 'AT-A', artifact: 'src/a.js', covers: ['R1'] },
          { name: 'AT-B', artifact: 'src/b.js', covers: ['R2'] },
        ],
        manual_tests: [],
      }
      const before = await buildTestFingerprints(withArtifact, 'P-1', dir)
      writeFileSync(join(dir, 'src', 'a.js'), 'export const a = 2\n')
      const after = await buildTestFingerprints(withArtifact, 'P-1', dir)
      expect(after.get('AT-A')).not.toBe(before.get('AT-A'))
      expect(after.get('AT-B')).toBe(before.get('AT-B'))
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
