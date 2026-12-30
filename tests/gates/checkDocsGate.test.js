import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { checkDocsGate } from '../../src/gates/checkpoint.js'

const VALID = {
  requirements: '# Requirements\n\n## R1\n\n- R1.1: THE SYSTEM SHALL crear un endpoint.\n',
  design: '# Design\n\n- `src/a.js` (crear)\n',
  tasks: '# Tasks\n\n- [ ] T1: Crear `src/a.js` (traza: R1)\n',
}

function fixture({ discovery = {}, graphifyStatus = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'harness-docsgate-'))
  const specs = join(dir, 'progress', 'P-1', 'specs')
  mkdirSync(specs, { recursive: true })
  writeFileSync(join(specs, 'requirements.md'), VALID.requirements)
  writeFileSync(join(specs, 'design.md'), VALID.design)
  writeFileSync(join(specs, 'tasks.md'), VALID.tasks)
  writeFileSync(join(dir, 'progress', 'P-1', 'discovery.json'), JSON.stringify({ feature: 'P-1', ...discovery }))
  if (graphifyStatus) {
    writeFileSync(join(dir, 'progress', 'P-1', 'graphify_context.status.json'), JSON.stringify(graphifyStatus))
  }
  return dir
}

describe('checkDocsGate — G01 contexto Graphify parcial', () => {
  test('specs válidos sin graphify → pasa', async () => {
    const dir = fixture()
    try {
      expect(await checkDocsGate('P-1', dir)).toMatchObject({ passed: true })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('partial con missing_levels y discovery sin declarar → bloquea', async () => {
    const dir = fixture({
      discovery: {},
      graphifyStatus: { status: 'partial', missing_levels: [3] },
    })
    try {
      const r = await checkDocsGate('P-1', dir)
      expect(r.passed).toBe(false)
      expect(r.errors.join(' ')).toMatch(/contexto Graphify parcial/i)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('partial declarado en discovery → pasa', async () => {
    const dir = fixture({
      discovery: { context: { status: 'partial', missing: ['nivel 3: query_failed'] } },
      graphifyStatus: { status: 'partial', missing_levels: [3] },
    })
    try {
      expect(await checkDocsGate('P-1', dir)).toMatchObject({ passed: true })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('HARNESS_GRAPHIFY_BEST_EFFORT=1 → no bloquea', async () => {
    const dir = fixture({
      discovery: {},
      graphifyStatus: { status: 'partial', missing_levels: [3] },
    })
    const prev = process.env.HARNESS_GRAPHIFY_BEST_EFFORT
    try {
      process.env.HARNESS_GRAPHIFY_BEST_EFFORT = '1'
      expect(await checkDocsGate('P-1', dir)).toMatchObject({ passed: true })
    } finally {
      if (prev === undefined) delete process.env.HARNESS_GRAPHIFY_BEST_EFFORT
      else process.env.HARNESS_GRAPHIFY_BEST_EFFORT = prev
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('degraded sin missing_levels (nivel 4 opcional) no bloquea', async () => {
    const dir = fixture({
      discovery: {},
      graphifyStatus: { status: 'degraded', missing_levels: [] },
    })
    try {
      expect(await checkDocsGate('P-1', dir)).toMatchObject({ passed: true })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('CLI-6: task que referencia path de otro ticket se rechaza en Gate 1', async () => {
    const dir = fixture()
    try {
      writeFileSync(join(dir, 'harness.config.json'), JSON.stringify({
        project: { source_paths: ['src/'] },
      }))
      writeFileSync(
        join(dir, 'progress', 'P-1', 'specs', 'tasks.md'),
        '# Tasks\n\n- [ ] T1: Editar `progress/OTRO-1/checks/verify.cjs` (traza: R1)\n'
      )
      const res = await checkDocsGate('P-1', dir)
      expect(res.passed).toBe(false)
      expect(res.errors.join(' ')).toContain('progress/OTRO-1/checks/verify.cjs')
      expect(res.errors.join(' ')).toContain('fuera de la frontera')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('CLI-1: read_only sólo se toma de metadata estructurada de discovery', async () => {
    const dir = fixture({ discovery: { read_only: true } })
    try {
      const r = await checkDocsGate('P-1', dir)
      expect(r.passed).toBe(false)
      expect(r.errors.join(' ')).toContain('read-only/spike')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('CLI-1: texto "MCP read-only" con read_only=false no bloquea specs', async () => {
    const dir = fixture({ discovery: { read_only: false } })
    try {
      const specs = join(dir, 'progress', 'P-1', 'specs')
      writeFileSync(join(specs, 'requirements.md'), '# Requirements\n\n## R1\n\n- R1.1: THE SYSTEM SHALL consultar catálogo MCP read-only y crear endpoint.\n')
      writeFileSync(join(specs, 'design.md'), '# Design\n\n- Integración con catálogo MCP read-only.\n- `src/a.js` (crear)\n')
      expect(await checkDocsGate('P-1', dir)).toMatchObject({ passed: true })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
