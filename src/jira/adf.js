// Extractor ADF → texto legible. Preserva párrafos y saltos; no trunca.
// Atlassian Document Format usa content[] anidado; los nodos de bloque se
// separan con una línea en blanco para que el agente no reciba todo en una
// sola línea (que muchos lectores recortan).
const BLOCK_TYPES = new Set([
  'paragraph',
  'heading',
  'blockquote',
  'listItem',
  'codeBlock',
  'panel',
  'tableRow',
  'rule',
])

function extractNode(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string') return node
  if (node.type === 'text') return node.text ?? ''
  if (node.type === 'hardBreak') return '\n'
  if (node.type === 'inlineCard' || node.type === 'mention' || node.type === 'emoji') {
    return node.attrs?.text ?? node.attrs?.url ?? ''
  }
  const content = (node.content ?? []).map(extractNode).join('')
  if (BLOCK_TYPES.has(node.type)) return `${content}\n\n`
  return content
}

export function extractAdfText(node) {
  if (!node) return ''
  const text = extractNode(node)
  return text
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
