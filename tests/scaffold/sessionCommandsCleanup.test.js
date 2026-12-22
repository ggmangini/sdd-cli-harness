import os from 'os'
import { join } from 'path'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'fs/promises'
import { generateSessionCommands, findRetiredSessionCommands } from '../../src/scaffold/generator.js'
import { RETIRED_SESSION_COMMANDS } from '../../src/scaffold/sessionCommands.js'

const RETIRED = 'harness-qa-validate'
const SIGNATURE = RETIRED_SESSION_COMMANDS[RETIRED]
const DIRS = ['.opencode/commands', '.claude/commands']

async function retiredFile(cwd, dir) {
  const full = join(cwd, dir)
  await mkdir(full, { recursive: true })
  const file = join(full, `${RETIRED}.md`)
  await writeFile(file, `# /${RETIRED} - ${SIGNATURE}\n`, 'utf8')
  return file
}

describe('limpieza de comandos de sesión retirados', () => {
  let cwd

  beforeEach(async () => {
    cwd = await mkdtemp(join(os.tmpdir(), 'harness-session-cleanup-'))
  })

  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true })
  })

  test('generateSessionCommands elimina el comando retirado generado', async () => {
    for (const dir of DIRS) await retiredFile(cwd, dir)

    await generateSessionCommands(cwd, null, true)

    for (const dir of DIRS) {
      await expect(readFile(join(cwd, dir, `${RETIRED}.md`), 'utf8')).rejects.toThrow()
    }
    const current = await readFile(join(cwd, '.opencode/commands/harness-tests.md'), 'utf8')
    expect(current).toContain('/harness-tests')
  })

  test('preserva un archivo personalizado con el mismo nombre', async () => {
    const custom = '# comando propio del proyecto\n'
    const file = join(cwd, '.opencode/commands', `${RETIRED}.md`)
    await mkdir(join(cwd, '.opencode/commands'), { recursive: true })
    await writeFile(file, custom, 'utf8')

    await generateSessionCommands(cwd, null, true)

    expect(await readFile(file, 'utf8')).toBe(custom)
  })

  test('findRetiredSessionCommands solo reporta los que conservan la firma generada', async () => {
    const generated = await retiredFile(cwd, '.opencode/commands')
    const custom = join(cwd, '.claude/commands', `${RETIRED}.md`)
    await mkdir(join(cwd, '.claude/commands'), { recursive: true })
    await writeFile(custom, '# custom\n', 'utf8')

    const found = await findRetiredSessionCommands(cwd)
    expect(found).toContain(generated)
    expect(found).not.toContain(custom)
  })
})
