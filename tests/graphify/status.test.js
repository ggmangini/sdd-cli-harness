import { mkdtempSync, existsSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { graphifyHealth, formatGraphifyHealth } from '../../src/graphify/health.js'
import { ensureGraphifyContextResult } from '../../src/graphify/handoff.js'
import { projectCollectionName } from '../../src/graphify/client.js'

describe('Graphify — estados reales', () => {
  test('deshabilitado no intenta red y no escribe cache', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'harness-graphify-'))
    try {
      const health = await graphifyHealth({ projectId: 'P-1', enabled: false })
      expect(health.status).toBe('disabled')
      expect(formatGraphifyHealth(health)).toContain('disabled')

      const result = await ensureGraphifyContextResult({
        ticketId: 'P-1', cwd, enabled: false,
      })
      expect(result.status).toBe('disabled')
      expect(result.attempts).toBe(0)
      expect(existsSync(join(cwd, 'progress', 'P-1', 'graphify_context.md'))).toBe(false)
    } finally { rmSync(cwd, { recursive: true, force: true }) }
  })

  test('el nombre de colección es estable y sanitizado', () => {
    expect(projectCollectionName('PRY-123')).toBe('project_pry_123')
    expect(projectCollectionName('')).toBe('project_default')
  })
})
