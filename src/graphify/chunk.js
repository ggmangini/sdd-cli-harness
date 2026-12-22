// Chunking determinístico para embeddings. El modelo local falla con textos
// largos ("input length exceeds the context length"); el CLI no debe omitir
// el archivo, debe partir el contenido en piezas indexables.
export const DEFAULT_CHUNK_CHARS = 3500
export const DEFAULT_CHUNK_OVERLAP = 200

function splitBySize(text, maxChars, overlap) {
  const chunks = []
  let start = 0
  while (start < text.length) {
    let end = Math.min(start + maxChars, text.length)
    if (end < text.length) {
      const cut = text.lastIndexOf('\n\n', end)
      if (cut > start + Math.floor(maxChars * 0.5)) end = cut
    }
    const piece = text.slice(start, end).trim()
    if (piece) chunks.push(piece)
    if (end >= text.length) break
    const next = end - overlap
    start = next > start ? next : end
  }
  return chunks
}

export function chunkText(text, {
  maxChars = DEFAULT_CHUNK_CHARS,
  overlap = DEFAULT_CHUNK_OVERLAP,
} = {}) {
  const clean = String(text ?? '')
  if (!clean.trim()) return []
  if (clean.length <= maxChars) return [clean]

  // Markdown: una sección es una unidad semántica. Se corta primero por
  // encabezado y solo se parte por tamaño si la sección excede el límite.
  const sections = clean.split(/(?=^#{1,6}\s+)/m).filter(part => part.trim())
  if (sections.length <= 1) return splitBySize(clean, maxChars, overlap)

  const chunks = []
  for (const section of sections) {
    if (section.length <= maxChars) {
      chunks.push(section.trim())
      continue
    }
    const heading = section.match(/^#{1,6}\s+.*$/m)?.[0] ?? ''
    for (const part of splitBySize(section, maxChars, overlap)) {
      if (heading && !part.startsWith(heading) && heading.length < Math.floor(maxChars / 3)) {
        chunks.push(`${heading}\n\n${part}`.slice(0, maxChars).trim())
      } else {
        chunks.push(part)
      }
    }
  }
  return chunks.filter(Boolean)
}
