import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { buildMcpCatalogHandoffNote } from '../../src/state/mcpHandoff.js'
import { updateTicketState } from '../../src/state/ticketState.js'

describe('handoff MCP condicional (PROMPT-34-08)', () => {
  test('sin catálogo o servidor no agrega nota', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-mcp-handoff-'))
    try {
      mkdirSync(join(dir, 'progress', 'T-1'), { recursive: true })
      expect(await buildMcpCatalogHandoffNote('T-1', dir)).toBe('')
      await updateTicketState('T-1', {
        environment_preflight: { mcp_catalog: [] },
      }, dir).catch(() => {})
      expect(await buildMcpCatalogHandoffNote('T-1', dir)).toBe('')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('con catálogo lista servers y pide verificación read-only o motivo/fallback', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-mcp-handoff-'))
    try {
      mkdirSync(join(dir, 'progress', 'T-1'), { recursive: true })
      writeFileSync(join(dir, 'progress', 'T-1', 'state.json'), JSON.stringify({
        ticket: 'T-1',
        version: 1,
        feature: 'T-1',
        environment_preflight: {
          status: 'ok',
          mcp_catalog: [
            { server: 'MockCRM', ok: true, tools: [] },
            { server: 'Analytics', ok: true, tools: [] },
          ],
        },
      }))
      const note = await buildMcpCatalogHandoffNote('T-1', dir)
      expect(note).toContain('MockCRM, Analytics')
      expect(note).toContain('environment_preflight.mcp_catalog')
      expect(note).toContain('harness mcp call')
      expect(note).toContain('motivo/fallback')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
