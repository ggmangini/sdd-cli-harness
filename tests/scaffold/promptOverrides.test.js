import os from 'os'
import { join } from 'path'
import { mkdtemp, mkdir, writeFile, rm } from 'fs/promises'
import {
  normalizePromptOverrides,
  loadPromptOverrides,
  applyPromptOverrides,
} from '../../src/scaffold/promptOverrides.js'
import { getAgentRoles } from '../../src/scaffold/agentRoles.js'

describe('prompt overrides versionados', () => {
  let cwd
  beforeEach(async () => {
    cwd = await mkdtemp(join(os.tmpdir(), 'harness-prompt-overrides-'))
  })
  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true })
  })

  test('normaliza el formato legacy y el versionado', () => {
    expect(normalizePromptOverrides(['leader'])).toMatchObject({ legacyRoles: ['leader'], entries: [] })
    expect(normalizePromptOverrides({ reviewer: 'prompts/reviewer.md' })).toMatchObject({
      legacyRoles: [],
      entries: [{ role: 'reviewer', path: 'prompts/reviewer.md' }],
    })
  })

  test('lee el override desde un path source y lo agrega al prompt base', async () => {
    await mkdir(join(cwd, 'prompts'), { recursive: true })
    await writeFile(join(cwd, 'prompts', 'reviewer.md'), '## Regla del proyecto\n- No salir del ticket.\n', 'utf8')
    const overrides = await loadPromptOverrides(cwd, { reviewer: 'prompts/reviewer.md' })
    const roles = getAgentRoles({ promptOverrides: overrides })

    expect(roles.reviewer.prompt).toContain('Review the files listed in `impl.files_modified` plus all declared docs')
    expect(roles.reviewer.prompt).toContain('## Project rules (source: prompts/reviewer.md)')
    expect(roles.reviewer.prompt).toContain('No salir del ticket')
  })

  test('rechaza overrides en paths generados o locales', async () => {
    await expect(loadPromptOverrides(cwd, { reviewer: '.harness/agents/prompts/reviewer.md' }))
      .rejects.toThrow(/generado\/local/)
    await expect(loadPromptOverrides(cwd, { reviewer: 'progress/P-1/reviewer.md' }))
      .rejects.toThrow(/generado\/local/)
  })

  test('falta el archivo o el rol es desconocido → error claro', async () => {
    await expect(loadPromptOverrides(cwd, { reviewer: 'prompts/no-existe.md' }))
      .rejects.toThrow(/no se pudo leer/)

    await mkdir(join(cwd, 'prompts'), { recursive: true })
    await writeFile(join(cwd, 'prompts', 'x.md'), 'x\n', 'utf8')
    const overrides = await loadPromptOverrides(cwd, { no_existe: 'prompts/x.md' })
    expect(() => applyPromptOverrides(getAgentRoles(), overrides)).toThrow(/rol desconocido/)
  })
})
