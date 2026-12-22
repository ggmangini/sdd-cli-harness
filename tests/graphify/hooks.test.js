import os from 'os'
import { join } from 'path'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'fs/promises'
import { installGitHooks } from '../../src/graphify/hooks.js'

describe('Graphify hooks — instalación sin TTY', () => {
  let cwd
  beforeEach(async () => {
    cwd = await mkdtemp(join(os.tmpdir(), 'harness-hooks-'))
    await mkdir(join(cwd, '.git', 'hooks'), { recursive: true })
  })
  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true })
  })

  test('instala post-merge y no pisa un hook existente', async () => {
    const custom = '#!/bin/sh\necho custom\n'
    await writeFile(join(cwd, '.git', 'hooks', 'post-commit'), custom, 'utf8')

    await installGitHooks(cwd)

    expect(await readFile(join(cwd, '.git', 'hooks', 'post-commit'), 'utf8')).toBe(custom)
    const postMerge = await readFile(join(cwd, '.git', 'hooks', 'post-merge'), 'utf8')
    expect(postMerge).toContain('graphify-index')
    expect(postMerge).toContain('--background')
  })

  test('migra un hook harness-owned viejo a --background', async () => {
    const old = '#!/bin/sh\nharness graphify-index --level 2 &\n'
    await writeFile(join(cwd, '.git', 'hooks', 'post-commit'), old, 'utf8')

    const res = await installGitHooks(cwd)

    expect(res.migrated).toContain('post-commit')
    const migrated = await readFile(join(cwd, '.git', 'hooks', 'post-commit'), 'utf8')
    expect(migrated).toContain('--background')
    expect(migrated).not.toContain('&')
  })

  test('no pisa un hook propio aunque no sea harness-owned', async () => {
    const custom = '#!/bin/sh\necho custom\n'
    await writeFile(join(cwd, '.git', 'hooks', 'post-merge'), custom, 'utf8')

    const res = await installGitHooks(cwd)

    expect(res.skipped).toContain('post-merge')
    expect(await readFile(join(cwd, '.git', 'hooks', 'post-merge'), 'utf8')).toBe(custom)
  })

  test('pre-commit usa doctor --hook (sin resolver ticket por proyección local)', async () => {
    await installGitHooks(cwd)
    const pre = await readFile(join(cwd, '.git', 'hooks', 'pre-commit'), 'utf8')
    expect(pre).toContain('harness doctor --hook')
  })
})
