import { mkdtempSync, writeFileSync, rmSync, mkdirSync, readFileSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { getAgentRoles } from '../../src/scaffold/agentRoles.js'
import { getSessionCommands } from '../../src/scaffold/sessionCommands.js'
import { getBaseTemplates } from '../../src/scaffold/templates.js'
import { writeToolingManifest, ensureToolingManifest, readToolingManifest } from '../../src/project/tooling.js'
import { toolingNeedsRefresh, ensureToolingAfterCheckout } from '../../src/scaffold/toolingLifecycle.js'

function makeDir() {
  return mkdtempSync(join(tmpdir(), 'harness-tooling-lifecycle-'))
}

describe('tooling lifecycle', () => {
  test('sin manifest no toca nada', async () => {
    const dir = makeDir()
    try {
      const status = await toolingNeedsRefresh(dir)
      expect(status.needed).toBe(false)
      const res = await ensureToolingAfterCheckout(dir)
      expect(res.skipped).toBe(true)
      expect(existsSync(join(dir, '.harness', 'tooling.json'))).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('regenera prompts/comandos viejos y actualiza el manifest', async () => {
    const dir = makeDir()
    try {
      await writeToolingManifest(dir)
      mkdirSync(join(dir, '.harness', 'agents', 'prompts'), { recursive: true })
      writeFileSync(join(dir, '.harness', 'agents', 'prompts', 'leader.md'), 'viejo\n')
      mkdirSync(join(dir, '.opencode', 'commands'), { recursive: true })
      writeFileSync(join(dir, '.opencode', 'commands', 'harness-start.md'), 'viejo\n')

      const status = await toolingNeedsRefresh(dir)
      expect(status.needed).toBe(true)
      expect(status.stale.length).toBeGreaterThan(0)

      const res = await ensureToolingAfterCheckout(dir, { allowPromptOverwrite: true })
      expect(res.regenerated).toBe(true)
      expect(readFileSync(join(dir, '.harness', 'agents', 'prompts', 'leader.md'), 'utf8'))
        .toBe(getAgentRoles().leader.prompt)
      expect(readFileSync(join(dir, '.opencode', 'commands', 'harness-start.md'), 'utf8'))
        .toBe(getSessionCommands()['harness-start'])
      expect(existsSync(join(dir, '.harness', 'tooling.json'))).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('A-01: un manifest nuevo no reclama prompts preexistentes', async () => {
    const dir = makeDir()
    try {
      mkdirSync(join(dir, '.harness', 'agents', 'prompts'), { recursive: true })
      writeFileSync(join(dir, '.harness', 'agents', 'prompts', 'leader.md'), 'personalizado\n')
      const created = await ensureToolingManifest(dir)
      expect(created.created).toBe(true)
      const manifest = await readToolingManifest(dir)
      expect(manifest.hashes['.harness/agents/prompts/leader.md']).toBeUndefined()
      await ensureToolingAfterCheckout(dir, { force: true })
      expect(readFileSync(join(dir, '.harness', 'agents', 'prompts', 'leader.md'), 'utf8'))
        .toBe('personalizado\n')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('A-01: sin permiso explícito no pisa un prompt personalizado', async () => {
    const dir = makeDir()
    try {
      await writeToolingManifest(dir)
      mkdirSync(join(dir, '.harness', 'agents', 'prompts'), { recursive: true })
      writeFileSync(join(dir, '.harness', 'agents', 'prompts', 'leader.md'), 'personalizado\n')
      const res = await ensureToolingAfterCheckout(dir, { force: true })
      expect(res.protectedPrompts.length).toBe(1)
      expect(readFileSync(join(dir, '.harness', 'agents', 'prompts', 'leader.md'), 'utf8'))
        .toBe('personalizado\n')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('A-01: un prompt generado obsoleto (hash del manifest) sí se actualiza', async () => {
    const dir = makeDir()
    try {
      mkdirSync(join(dir, '.harness', 'agents', 'prompts'), { recursive: true })
      writeFileSync(join(dir, '.harness', 'agents', 'prompts', 'leader.md'), 'version-vieja\n')
      // Simula que el CLI escribió exactamente ese contenido en el pasado.
      await writeToolingManifest(dir, ['.harness/agents/prompts'])
      writeFileSync(join(dir, '.harness', 'agents', 'prompts', 'leader.md'), 'version-vieja\n')
      const res = await ensureToolingAfterCheckout(dir, { force: true })
      expect(res.protectedPrompts).toEqual([])
      expect(readFileSync(join(dir, '.harness', 'agents', 'prompts', 'leader.md'), 'utf8'))
        .toBe(getAgentRoles().leader.prompt)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('regenera AGENTS.md/CLAUDE.md existentes desde el template', async () => {
    const dir = makeDir()
    try {
      await ensureToolingManifest(dir)
      writeFileSync(join(dir, 'AGENTS.md'), 'viejo\n')
      writeFileSync(join(dir, 'CLAUDE.md'), 'viejo\n')
      await ensureToolingAfterCheckout(dir, { force: true })
      const templates = getBaseTemplates('')
      expect(readFileSync(join(dir, 'AGENTS.md'), 'utf8')).toBe(templates['AGENTS.md'])
      expect(readFileSync(join(dir, 'CLAUDE.md'), 'utf8')).toBe(templates['CLAUDE.md'])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('manifest con paths faltantes dispara regeneración', async () => {
    const dir = makeDir()
    try {
      await writeToolingManifest(dir, ['.harness/agents/prompts', 'AGENTS.md'])
      const status = await toolingNeedsRefresh(dir)
      expect(status.needed).toBe(true)
      expect(status.missing.length).toBeGreaterThan(0)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
