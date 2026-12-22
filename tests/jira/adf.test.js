import { extractAdfText } from '../../src/jira/adf.js'

describe('ADF → texto', () => {
  test('H9: conserva párrafos y no trunca descripciones largas', () => {
    const paragraphs = Array.from({ length: 5 }, (_, index) => ({
      type: 'paragraph',
      content: [{ type: 'text', text: `Párrafo ${index + 1}: ${'x'.repeat(1400)}` }],
    }))
    const text = extractAdfText({ type: 'doc', content: paragraphs })
    expect(text).toContain('Párrafo 1:')
    expect(text).toContain('Párrafo 5:')
    expect(text).toContain('\n\n')
    expect(text.length).toBeGreaterThan(7000)
  })

  test('hardBreak y listas conservan separación legible', () => {
    const text = extractAdfText({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'línea 1' }, { type: 'hardBreak' }, { type: 'text', text: 'línea 2' }] },
        { type: 'bulletList', content: [
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'item A' }] }] },
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'item B' }] }] },
        ] },
      ],
    })
    expect(text).toContain('línea 1\nlínea 2')
    expect(text).toContain('item A')
    expect(text).toContain('item B')
  })
})
