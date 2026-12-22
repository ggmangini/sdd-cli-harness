import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { applyDetectedConfig } from '../../src/commands/setup.js'

function makeProject() {
  const dir = mkdtempSync(join(tmpdir(), 'harness-setup-docs-'))
  mkdirSync(join(dir, 'docs'), { recursive: true })
  writeFileSync(join(dir, 'docs', 'runbook.md'), '# Runbook operativo\n', 'utf8')
  return dir
}

describe('setup: docs propios', () => {
  test('applyDetectedConfig agrega contratos faltantes sin pisar existentes', async () => {
    const dir = makeProject()
    try {
      const config = { project: { name: 'demo' }, qa: {} }
      const result = await applyDetectedConfig(dir, config, {})
      expect(result.config.project.doc_contracts['docs/runbook.md']).toMatchObject({
        purpose: 'Runbook operativo',
        maintainer: 'leader',
      })
      expect(result.applied).toContain('project.doc_contracts (1)')

      const existing = {
        project: {
          name: 'demo',
          doc_contracts: { 'docs/runbook.md': { purpose: 'Contrato existente' } },
        },
        qa: {},
      }
      const second = await applyDetectedConfig(dir, existing, {})
      expect(second.config.project.doc_contracts['docs/runbook.md'].purpose).toBe('Contrato existente')
      expect(second.applied).not.toContain('project.doc_contracts (1)')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
