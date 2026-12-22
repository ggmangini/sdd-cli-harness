import os from 'os'
import { join } from 'path'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'fs/promises'
import { writeSpecsSafely, contentHash } from '../../src/specs/writer.js'

const specs = {
  requirements: '# Requirements\n\n- R1.1: something\n',
  design: '# Design\n\n- `src/a.js`\n',
  tasks: '# Tasks\n\n- [ ] T1: a (traza: R1.1)\n',
}

describe('writeSpecsSafely', () => {
  let cwd
  beforeEach(async () => {
    cwd = await mkdtemp(join(os.tmpdir(), 'harness-specs-'))
    await mkdir(cwd, { recursive: true })
  })
  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true })
  })

  test('escribe specs cuando no existen', async () => {
    const res = await writeSpecsSafely(cwd, specs)
    expect(res.written).toHaveLength(3)
    expect(await readFile(join(cwd, 'requirements.md'), 'utf8')).toContain('R1.1')
  })

  test('conserva specs existentes y elimina copias .generated.md', async () => {
    await writeFile(join(cwd, 'requirements.md'), '# refinado a mano\n')
    await writeFile(join(cwd, 'requirements.generated.md'), 'vieja copia\n')
    const res = await writeSpecsSafely(cwd, specs)
    expect(await readFile(join(cwd, 'requirements.md'), 'utf8')).toBe('# refinado a mano\n')
    await expect(readFile(join(cwd, 'requirements.generated.md'), 'utf8')).rejects.toThrow()
    expect(res.preserved.map(p => p.existing)).toContain(join(cwd, 'requirements.md'))
    expect(res.removed).toContain(join(cwd, 'requirements.generated.md'))
  })

  test('only regenera solo las secciones indicadas', async () => {
    await writeFile(join(cwd, 'requirements.md'), '# requirements humano\n')
    await writeFile(join(cwd, 'design.md'), '# design humano\n')
    await writeFile(join(cwd, 'tasks.md'), '# tasks humano\n')
    await writeSpecsSafely(cwd, specs, { only: new Set(['design']) })
    expect(await readFile(join(cwd, 'requirements.md'), 'utf8')).toBe('# requirements humano\n')
    expect(await readFile(join(cwd, 'design.md'), 'utf8')).toContain('# Design')
    expect(await readFile(join(cwd, 'tasks.md'), 'utf8')).toBe('# tasks humano\n')
  })

  test('--force-specs sobrescribe', async () => {
    await writeFile(join(cwd, 'requirements.md'), '# viejo\n')
    await writeSpecsSafely(cwd, specs, { force: true })
    expect(await readFile(join(cwd, 'requirements.md'), 'utf8')).toContain('R1.1')
  })

  test('CLI-03: con outputHashes preserva refinado y solo regenera si coincide con el último generado', async () => {
    const generated = '# Design generado\n'
    await writeFile(join(cwd, 'design.md'), generated)
    await writeFile(join(cwd, 'requirements.md'), '# refinado por spec_author\n')
    const outputHashes = {
      design: contentHash(generated),
      requirements: contentHash('# requirements generado viejo\n'),
    }
    const res = await writeSpecsSafely(cwd, specs, {
      only: new Set(['design', 'requirements']),
      outputHashes,
    })
    expect(await readFile(join(cwd, 'design.md'), 'utf8')).toContain('# Design')
    expect(await readFile(join(cwd, 'requirements.md'), 'utf8')).toBe('# refinado por spec_author\n')
    expect(res.refined.map(r => r.name)).toEqual(['requirements'])
  })
})
