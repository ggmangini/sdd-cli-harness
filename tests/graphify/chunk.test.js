import { chunkText } from '../../src/graphify/chunk.js'
import { isIndexableFile } from '../../src/graphify/indexer.js'
import { queryErrorCode } from '../../src/graphify/client.js'

describe('Graphify — chunking, exclusiones y errores', () => {
  test('chunkText parte textos largos sin perder el final', () => {
    const text = ('línea de prueba\n\n').repeat(1000)
    const chunks = chunkText(text, { maxChars: 500, overlap: 50 })
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.every(c => c.length <= 500)).toBe(true)
    expect(chunks.join('')).toContain('línea de prueba')
    expect(chunks.at(-1)).toContain('línea de prueba')
  })

  test('corta por secciones Markdown antes que por tamaño', () => {
    const text = `# Doc\n\n## A\n\n${'a'.repeat(400)}\n\n## B\n\n${'b'.repeat(400)}`
    const chunks = chunkText(text, { maxChars: 500, overlap: 0 })
    expect(chunks.length).toBeGreaterThanOrEqual(2)
    expect(chunks.some(chunk => chunk.startsWith('## A'))).toBe(true)
    expect(chunks.some(chunk => chunk.startsWith('## B'))).toBe(true)
  })

  test('isIndexableFile excluye tooling y estado de tickets', () => {
    expect(isIndexableFile('docs/architecture.md')).toBe(true)
    expect(isIndexableFile('src/foo.ts')).toBe(true)
    expect(isIndexableFile('.claude/agents/qa.md')).toBe(false)
    expect(isIndexableFile('.opencode/commands/run.md')).toBe(false)
    expect(isIndexableFile('AGENTS.md')).toBe(false)
    expect(isIndexableFile('progress/PROJ-1/specs/requirements.md')).toBe(false)
    expect(isIndexableFile('node_modules/x/index.js')).toBe(false)
    expect(isIndexableFile('test-results/.last-run.json')).toBe(false)
    expect(isIndexableFile('specs/PROJ-1/requirements.md')).toBe(false)
    expect(isIndexableFile('specs/PROJ-1/requirements.md', { ticketIds: ['PROJ-1'] })).toBe(false)
    expect(isIndexableFile('docs/core/demo.core.md')).toBe(true)
  })

  test('queryErrorCode reconoce could not be found', () => {
    expect(queryErrorCode('The requested resource could not be found: /collections/x'))
      .toBe('collection_not_found')
    expect(queryErrorCode('fetch failed')).toBe('query_failed')
  })
})
