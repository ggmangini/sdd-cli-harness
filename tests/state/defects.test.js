import { mkdtempSync, mkdirSync, rmSync, readFileSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  appendDefect,
  readDefects,
  openDefects,
  resolveDefect,
  resolveDefectsBefore,
  resolveDefectsByKind,
  resolveInstrumentSuspects,
  formatDefect,
} from '../../src/state/defects.js'

function makeDir() {
  const dir = mkdtempSync(join(tmpdir(), 'harness-defects-'))
  mkdirSync(join(dir, 'progress', 'P-1'), { recursive: true })
  return dir
}

describe('defectos con dueño', () => {
  test('dedupe por kind+owner+comando y actualiza evidencia', async () => {
    const dir = makeDir()
    try {
      await appendDefect('P-1', {
        kind: 'check_defect', owner: 'qa',
        command: 'node check.js', description: 'instrumento',
        evidence: ['falló'],
      }, dir)
      await appendDefect('P-1', {
        kind: 'check_defect', owner: 'qa',
        command: 'node check.js', description: 'instrumento',
        evidence: ['falló de nuevo'],
      }, dir)
      const list = await readDefects('P-1', dir)
      expect(list).toHaveLength(1)
      expect(list[0].evidence).toEqual(['falló de nuevo'])
      expect(existsSync(join(dir, 'progress', 'P-1', 'defects.json'))).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('separa abiertos de resueltos y expone el owner', async () => {
    const dir = makeDir()
    try {
      await appendDefect('P-1', {
        kind: 'artifact_invalid', owner: 'reviewer',
        artifact: 'progress/P-1/review.json',
        description: 'schema inválido',
      }, dir)
      const [open] = openDefects(await readDefects('P-1', dir))
      expect(open.owner).toBe('reviewer')
      expect(formatDefect(open)).toContain('reviewer')
      await resolveDefect('P-1', open.id, dir)
      expect(openDefects(await readDefects('P-1', dir))).toEqual([])
      const raw = JSON.parse(readFileSync(join(dir, 'progress', 'P-1', 'defects.json'), 'utf8'))
      expect(raw[0].status).toBe('resolved')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
  test('resuelve solo los defectos del gate que pas?', async () => {
    const dir = makeDir()
    try {
      await appendDefect('P-1', {
        kind: 'product_failed', owner: 'implementer', gate: 'tests',
        command: 'AT-1', description: 'fall?',
      }, dir)
      await appendDefect('P-1', {
        kind: 'product_failed', owner: 'implementer', gate: 'docs',
        command: 'AT-2', description: 'otro',
      }, dir)
      const before = new Date(Date.now() + 1000).toISOString()
      const next = await resolveDefectsBefore('P-1', before, {
        cwd: dir, gate: 'tests', kinds: ['product_failed'],
      })
      expect(next.find(d => d.command === 'AT-1').status).toBe('resolved')
      expect(next.find(d => d.command === 'AT-2').status).toBe('open')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('resuelve instrument_suspect revalidado con trazabilidad', async () => {
    const dir = makeDir()
    try {
      await appendDefect('P-1', {
        kind: 'instrument_suspect', owner: 'qa',
        command: 'node check.js', description: 'sospechoso',
      }, dir)
      const next = await resolveInstrumentSuspects('P-1', { resolution: 'revalidated' }, dir)
      expect(next[0].status).toBe('resolved')
      expect(next[0].resolved_by).toBe('gate:tests')
      expect(next[0].resolution).toBe('revalidated')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('resolveDefectsByKind cierra check_defect previos al corregir la matriz', async () => {
    const dir = makeDir()
    try {
      await appendDefect('P-1', {
        kind: 'check_defect', owner: 'qa',
        command: 'AT-1', description: 'read_only contradictorio',
      }, dir)
      await appendDefect('P-1', {
        kind: 'product_failed', owner: 'implementer',
        command: 'AT-2', description: 'producto',
      }, dir)
      const res = await resolveDefectsByKind('P-1', 'check_defect', {
        cwd: dir, resolvedBy: 'qa-validate', resolution: 'matrix_fixed',
      })
      expect(res.changed).toBe(true)
      const list = await readDefects('P-1', dir)
      expect(list.find(d => d.kind === 'check_defect').status).toBe('resolved')
      expect(list.find(d => d.kind === 'check_defect').resolved_by).toBe('qa-validate')
      expect(list.find(d => d.kind === 'product_failed').status).toBe('open')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
