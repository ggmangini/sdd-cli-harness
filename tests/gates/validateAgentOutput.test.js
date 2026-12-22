import os from 'os'
import { join } from 'path'
import { mkdtemp, mkdir, rm } from 'fs/promises'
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
})
