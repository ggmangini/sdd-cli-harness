import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  parseEnvContent,
  readProjectEnv,
  loadProjectEnv,
  formatEnvValue,
  upsertEnvFile,
} from '../../src/config/envFile.js'

describe('envFile — .env del proyecto para refs MCP', () => {
  test('parsea comentarios, export, comillas y valores con espacios', () => {
    const parsed = parseEnvContent([
      '# comentario',
      'FOO=bar',
      'export QUOTED="hola mundo"',
      "SINGLE='valor # no comentario'",
      'WITH_COMMENT=abc # comentario',
      '',
    ].join('\n'))
    expect(parsed).toEqual({
      FOO: 'bar',
      QUOTED: 'hola mundo',
      SINGLE: 'valor # no comentario',
      WITH_COMMENT: 'abc',
    })
  })

  test('lee .env y .env.local (local pisa), y process.env tiene prioridad', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-envfile-'))
    try {
      writeFileSync(join(dir, '.env'), 'A=desde-env\nB=desde-env\n')
      writeFileSync(join(dir, '.env.local'), 'B=desde-local\n')
      expect(await readProjectEnv(dir)).toEqual({ A: 'desde-env', B: 'desde-local' })
      const merged = await loadProjectEnv(dir, { A: 'desde-proceso' })
      expect(merged.A).toBe('desde-proceso')
      expect(merged.B).toBe('desde-local')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('upsert actualiza existente, agrega nuevos, preserva el resto y agrega .env a .gitignore', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-envupsert-'))
    try {
      writeFileSync(join(dir, '.env'), '# config\nEXISTING=1\nOTHER=keep\n')
      writeFileSync(join(dir, '.gitignore'), 'node_modules/\n')
      const res = await upsertEnvFile(dir, {
        EXISTING: '2',
        NEW_TOKEN: 'Bearer abc 123',
      })
      expect(res.changed).toBe(true)
      expect(res.keys).toEqual(['EXISTING', 'NEW_TOKEN'])
      const raw = readFileSync(join(dir, '.env'), 'utf8')
      expect(raw).toContain('# config\n')
      expect(raw).toContain('EXISTING=2\n')
      expect(raw).toContain('OTHER=keep\n')
      expect(raw).toContain('NEW_TOKEN="Bearer abc 123"\n')
      expect(parseEnvContent(raw).NEW_TOKEN).toBe('Bearer abc 123')
      expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toContain('.env')
      // Idempotente
      const again = await upsertEnvFile(dir, { EXISTING: '2', NEW_TOKEN: 'Bearer abc 123' })
      expect(again.changed).toBe(false)
      expect(formatEnvValue('simple')).toBe('simple')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
