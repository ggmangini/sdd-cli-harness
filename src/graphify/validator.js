const REQUIRED_SECTIONS = {
  component: ['Descripción', 'Cómo instanciar', 'Dependencias', 'Zonas mutables', 'Zonas estables', 'Contexto de origen'],
  lesson:    ['Qué pasó', 'Contexto', 'Qué se intentó antes', 'Qué resolvió el problema', 'Señales de alerta', 'Aplica a'],
  guideline: ['La regla', 'Por qué existe', 'Qué viola esta regla', 'Excepciones conocidas', 'Cómo verificar cumplimiento', 'Contexto de origen'],
  decision:  ['El problema que resolvía', 'Alternativas descartadas', 'La decisión tomada', 'Trade-offs aceptados', 'Cuándo revisarla'],
}

export const VALID_CATEGORIES = Object.keys(REQUIRED_SECTIONS)

/**
 * Verifica que el .core.md tiene todas las secciones requeridas
 * y que cada sección tiene contenido real (no solo el header vacío).
 */
export function validateCoreMd(content, category) {
  const required = REQUIRED_SECTIONS[category]
  if (!required) throw new Error(`Categoría desconocida: ${category}. Válidas: ${VALID_CATEGORIES.join(', ')}`)

  const missing = []
  const empty   = []

  for (const section of required) {
    const headerRe = new RegExp(`## ${section}`, 'i')
    if (!headerRe.test(content)) {
      missing.push(section)
      continue
    }

    // Extraer contenido después del header hasta el próximo ## o fin de archivo
    const parts = content.split(headerRe)
    const afterHeader = parts[1] ?? ''
    const beforeNext  = afterHeader.split(/\n## /)[0] ?? ''
    const actual      = beforeNext.replace(/\n/g, ' ').trim()

    if (actual.length < 5) empty.push(section)
  }

  const errors = []
  if (missing.length) errors.push(`Secciones faltantes:\n${missing.map(s => `  - ${s}`).join('\n')}`)
  if (empty.length)   errors.push(`Secciones vacías (añade contenido):\n${empty.map(s => `  - ${s}`).join('\n')}`)

  if (errors.length) throw new Error(`${category} .core.md inválido:\n${errors.join('\n')}`)
  return true
}
