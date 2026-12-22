import os from 'os'
import { join } from 'path'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'fs/promises'
import { appendGraphifyContextToCurrent, readGraphifyContext } from '../../src/graphify/handoff.js'

describe('Graphify handoff — current.md', () => {
  let cwd
  beforeEach(async () => {
    cwd = await mkdtemp(join(os.tmpdir(), 'harness-handoff-'))
    await mkdir(join(cwd, 'progress', 'PROJ-1'), { recursive: true })
    await writeFile(join(cwd, 'progress', 'current.md'), '# Current Task\n\nHaz algo.\n', 'utf8')
    await writeFile(
      join(cwd, 'progress', 'PROJ-1', 'graphify_context.md'),
      '\n\n## [GRAPHIFY CONTEXT]\n\n### Nivel 3\n\npatrón\n',
      'utf8'
    )
  })
  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true })
  })

  test('lee el contexto cacheado y lo agrega una sola vez', async () => {
    expect(await readGraphifyContext('PROJ-1', cwd)).toContain('GRAPHIFY CONTEXT')
    expect(await appendGraphifyContextToCurrent('PROJ-1', cwd)).toBe(true)
    const current = await readFile(join(cwd, 'progress', 'current.md'), 'utf8')
    expect(current).toContain('Haz algo.')
    expect(current).toContain('Nivel 3')
    expect(await appendGraphifyContextToCurrent('PROJ-1', cwd)).toBe(false)
  })
})
