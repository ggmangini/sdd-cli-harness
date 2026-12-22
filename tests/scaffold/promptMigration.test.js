import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { migrateLegacyPromptOverrides, extractProjectRules } from '../../src/scaffold/promptMigration.js'
import { getAgentRoles } from '../../src/scaffold/agentRoles.js'
import { contentHash } from '../../src/project/tooling.js'

describe('migración automática de prompt overrides legacy', () => {
  test('extrae solo reglas del proyecto y actualiza config', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-prompt-migration-'))
    try {
      mkdirSync(join(dir, '.harness', 'agents', 'prompts'), { recursive: true })
      const base = getAgentRoles().leader.prompt
      writeFileSync(join(dir, '.harness', 'agents', 'prompts', 'leader.md'), base + '\n\n## Project rules\n\n- Regla local.\n', 'utf8')
      writeFileSync(join(dir, 'harness.config.json'), JSON.stringify({
        project: { name: 'demo', prompt_overrides: ['leader'] },
      }), 'utf8')
      const result = await migrateLegacyPromptOverrides(dir, {
        project: { name: 'demo', prompt_overrides: ['leader'] },
      })
      expect(result.migrated).toBe(true)
      expect(result.files).toEqual(['prompts/leader.md'])
      expect(readFileSync(join(dir, 'prompts', 'leader.md'), 'utf8')).toContain('Regla local')
      const config = JSON.parse(readFileSync(join(dir, 'harness.config.json'), 'utf8'))
      expect(config.project.prompt_overrides.leader).toBe('prompts/leader.md')
      expect(config.project.source_paths).toContain('prompts/')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('extractProjectRules distingue base, prefijo, proyecto y ambigüedad', () => {
    const base = '# Role: X\n\nBase rule.'
    expect(extractProjectRules(base, base)).toEqual({ kind: 'base-only', rules: '' })
    expect(extractProjectRules(`${base}\n\n- Local rule.`, base)).toMatchObject({
      kind: 'base-prefix', rules: '- Local rule.',
    })
    expect(extractProjectRules('- Only project rule.', base)).toEqual({
      kind: 'project-only', rules: '- Only project rule.',
    })
    expect(extractProjectRules(`- Before\n${base}\n- After`, base)).toMatchObject({
      kind: 'ambiguous',
    })
    expect(extractProjectRules(`${base}\n\n- Local\n${base}`, base)).toMatchObject({
      kind: 'ambiguous',
    })
  })

  test('una base editada se detecta como ambigua, no como reglas de proyecto', () => {
    const base = getAgentRoles().leader.prompt
    const modified = base.replace('You are the project leader.', 'You are the project leader!')
    expect(modified).not.toBe(base)
    expect(extractProjectRules(modified, base)).toMatchObject({ kind: 'ambiguous' })
  })

  test('normaliza CRLF al extraer reglas', () => {
    const base = '# Role: X\n\nBase.'
    expect(extractProjectRules(`${base.replace(/\n/g, '\r\n')}\r\n\r\n- Local\r\n`, base)).toMatchObject({
      kind: 'base-prefix', rules: '- Local',
    })
  })

  test('detecta personalización aunque el config no liste prompt_overrides', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-prompt-migration-'))
    try {
      mkdirSync(join(dir, '.harness', 'agents', 'prompts'), { recursive: true })
      const base = getAgentRoles().leader.prompt
      writeFileSync(join(dir, '.harness', 'agents', 'prompts', 'leader.md'), `${base}\n\n- Regla detectada.\n`, 'utf8')
      const result = await migrateLegacyPromptOverrides(dir, { project: { name: 'demo' } })
      expect(result.detected.map(item => item.role)).toContain('leader')
      expect(result.migrated).toBe(true)
      expect(readFileSync(join(dir, 'prompts', 'leader.md'), 'utf8')).toContain('Regla detectada')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('caso ambiguo no escribe ni cambia config: conserva legacy', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-prompt-migration-'))
    try {
      mkdirSync(join(dir, '.harness', 'agents', 'prompts'), { recursive: true })
      const base = getAgentRoles().leader.prompt
      writeFileSync(join(dir, '.harness', 'agents', 'prompts', 'leader.md'), `- Antes\n${base}\n- Después\n`, 'utf8')
      const config = { project: { name: 'demo', prompt_overrides: ['leader'] } }
      writeFileSync(join(dir, 'harness.config.json'), JSON.stringify(config), 'utf8')
      const result = await migrateLegacyPromptOverrides(dir, config)
      expect(result.blocked).toBe(true)
      expect(result.ambiguous[0].role).toBe('leader')
      expect(() => readFileSync(join(dir, 'prompts', 'leader.md'), 'utf8')).toThrow()
      const after = JSON.parse(readFileSync(join(dir, 'harness.config.json'), 'utf8'))
      expect(after.project.prompt_overrides).toEqual(['leader'])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('prompt generado por CLI anterior (hash en manifest) no bloquea y normaliza config', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-prompt-migration-'))
    try {
      mkdirSync(join(dir, '.harness', 'agents', 'prompts'), { recursive: true })
      const base = getAgentRoles().leader.prompt
      const oldGenerated = `${base}\n\n- Línea de una base anterior.\n`
      const rel = '.harness/agents/prompts/leader.md'
      writeFileSync(join(dir, rel), oldGenerated, 'utf8')
      writeFileSync(join(dir, '.harness', 'tooling.json'), JSON.stringify({
        version: 1,
        paths: [rel],
        hashes: { [rel]: contentHash(oldGenerated) },
      }), 'utf8')
      const config = { project: { name: 'demo', prompt_overrides: ['leader'] } }
      writeFileSync(join(dir, 'harness.config.json'), JSON.stringify(config), 'utf8')
      const result = await migrateLegacyPromptOverrides(dir, config)
      expect(result.blocked).toBe(false)
      expect(result.skipped).toContainEqual({ role: 'leader', reason: 'generated-untouched' })
      expect(result.files).toEqual([])
      expect(() => readFileSync(join(dir, 'prompts', 'leader.md'), 'utf8')).toThrow()
      const after = JSON.parse(readFileSync(join(dir, 'harness.config.json'), 'utf8'))
      expect(after.project.prompt_overrides).toEqual({})
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('archivo igual a la base no crea override vacío', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-prompt-migration-'))
    try {
      mkdirSync(join(dir, '.harness', 'agents', 'prompts'), { recursive: true })
      const base = getAgentRoles().leader.prompt
      writeFileSync(join(dir, '.harness', 'agents', 'prompts', 'leader.md'), base, 'utf8')
      const config = { project: { name: 'demo', prompt_overrides: ['leader'] } }
      writeFileSync(join(dir, 'harness.config.json'), JSON.stringify(config), 'utf8')
      const result = await migrateLegacyPromptOverrides(dir, config)
      expect(result.migrated).toBe(false)
      expect(result.skipped[0]).toMatchObject({ role: 'leader', reason: 'base-only' })
      expect(() => readFileSync(join(dir, 'prompts', 'leader.md'), 'utf8')).toThrow()
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
