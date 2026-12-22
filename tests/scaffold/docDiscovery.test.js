import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  discoverProjectDocs,
  detectProjectDocs,
  syncProjectDocContracts,
} from '../../src/scaffold/docDiscovery.js'

function makeDocs(files = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'harness-docs-'))
  mkdirSync(join(dir, 'docs'), { recursive: true })
  for (const [name, content] of Object.entries(files)) {
    const path = join(dir, 'docs', name)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, content, 'utf8')
  }
  return dir
}

describe('docs propios: descubrimiento y contratos', () => {
  test('descubre docs/** y excluye los documentos base', async () => {
    const dir = makeDocs({
      'specs.md': '# EARS\n',
      'runbook.md': '# Runbook operativo\n\nPasos de despliegue.\n',
      'nested/security.md': '# Política de seguridad\n',
    })
    try {
      const docs = await discoverProjectDocs(dir)
      expect(docs).toEqual([
        'docs/nested/security.md',
        'docs/runbook.md',
        'docs/specs.md',
      ])
      const detected = await detectProjectDocs(dir)
      expect(detected.custom).toEqual(['docs/nested/security.md', 'docs/runbook.md'])
      expect(Object.keys(detected.missing)).toEqual([
        'docs/nested/security.md',
        'docs/runbook.md',
      ])
      expect(detected.missing['docs/runbook.md']).toMatchObject({
        purpose: 'Runbook operativo',
        readers: ['leader'],
        maintainer: 'leader',
        owner_inferred: true,
      })
      expect(detected.missing['docs/runbook.md'].updateWhen).toContain('docs/runbook.md')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('infiere readers y maintainer desde context_docs_by_role', async () => {
    const dir = makeDocs({ 'runbook.md': '# Runbook operativo\n' })
    try {
      const detected = await detectProjectDocs(dir, {
        contextDocsByRole: { qa: ['docs/runbook.md'], leader: ['docs/conventions.md'] },
      })
      expect(detected.missing['docs/runbook.md']).toMatchObject({
        readers: ['qa'],
        maintainer: 'qa',
      })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('sync solo agrega faltantes y es idempotente', async () => {
    const dir = makeDocs({
      'runbook.md': '# Runbook operativo\n',
      'existing.md': '# Existente\n',
    })
    try {
      const project = {
        doc_contracts: {
          'docs/existing.md': {
            purpose: 'Contrato ya declarado',
            readers: ['leader'],
            maintainer: 'leader',
            updateWhen: 'cuando cambie',
          },
        },
      }
      const first = await syncProjectDocContracts(dir, project)
      expect(first.added).toEqual(['docs/runbook.md'])
      expect(first.project.doc_contracts['docs/existing.md'].purpose).toBe('Contrato ya declarado')
      expect(first.project.doc_contracts['docs/runbook.md'].purpose).toBe('Runbook operativo')
      const second = await syncProjectDocContracts(dir, first.project)
      expect(second.added).toEqual([])
      expect(second.project).toBe(first.project)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
