import os from 'os'
import { join } from 'path'
import { mkdtemp, mkdir, rm, writeFile } from 'fs/promises'
import { validateAgentOutput } from '../../src/gates/checkpoint.js'
import { readDefects } from '../../src/state/defects.js'

describe('validateAgentOutput: defectos y artefactos', () => {
  let cwd

  beforeEach(async () => {
    cwd = await mkdtemp(join(os.tmpdir(), 'harness-agent-output-'))
    await mkdir(join(cwd, 'progress', 'P-1'), { recursive: true })
  })

  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true })
  })

  test('un sondeo con recordDefect:false no escribe defects.json', async () => {
    const result = await validateAgentOutput('programador', 'P-1', 0, cwd, { recordDefect: false })
    expect(result.valid).toBe(false)
    expect(await readDefects('P-1', cwd)).toEqual([])
  })

  test('el defecto usa el path real del artefacto, no <role>.json', async () => {
    await validateAgentOutput('programador', 'P-1', 0, cwd, { recordDefect: true, gate: 'docs' })
    const [defect] = await readDefects('P-1', cwd)
    expect(defect.artifact).toBe('progress/P-1/impl.json')
    expect(defect.gate).toBe('docs')
  })

  test('evidencia de gate inválida se detecta al validar impl.json (no recién en Gate 2)', async () => {
    await writeFile(join(cwd, 'progress', 'P-1', 'impl.json'), JSON.stringify({
      feature: 'P-1',
      files_modified: [],
      tests_run: [],
      gates: [{
        name: 'build', command: 'npm run build', status: 'passed',
        run_id: 'r1', evidence: 'ok',
      }],
    }))
    const res = await validateAgentOutput('programador', 'P-1', 0, cwd, { recordDefect: false })
    expect(res.valid).toBe(false)
    expect(res.errors.join(' ')).toContain('passed exige exit_code=0')
  })
})
