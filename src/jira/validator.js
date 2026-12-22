// ─── EARS patterns ───────────────────────────────────────────────────────────

// EARS permite un sujeto explícito: "THE SYSTEM SHALL", "THE verificador
// SHALL", etc. No exigimos el literal "THE SYSTEM".
const EARS_SUBJECT = String.raw`THE\s+[A-Za-z0-9][A-Za-z0-9 _.\-]{1,80}?\s+SHALL`
const EARS_PATTERNS = [
  new RegExp(`\\b${EARS_SUBJECT}\\b`, 'i'),
  new RegExp(`\\bWHEN\\b[\\s\\S]{3,}?\\b${EARS_SUBJECT}\\b`, 'i'),
  new RegExp(`\\bIF\\b[\\s\\S]{3,}?\\bTHEN\\b[\\s\\S]{3,}?\\b${EARS_SUBJECT}\\b`, 'i'),
  new RegExp(`\\bWHERE\\b[\\s\\S]{3,}?\\b${EARS_SUBJECT}\\b`, 'i'),
  new RegExp(`\\bWHILE\\b[\\s\\S]{3,}?\\b${EARS_SUBJECT}\\b`, 'i'),
]

function hasEARS(text) {
  return EARS_PATTERNS.some(p => p.test(text ?? ''))
}

// ─── Extract EARS sentences (reutilizado por el generador de specs) ───────────

export function extractEARSLines(text) {
  const normalized = (text ?? '').replace(/\r\n/g, '\n')
  // Candidatos: líneas no vacías + fragmentos separados por punto+espacio
  const candidates = normalized
    .split('\n')
    .flatMap(line => line.split(/(?<=\.)\s+(?=[A-Z0-9"`(])/))
    .map(s => s.replace(/\s+/g, ' ').trim())
    .filter(s => s.length > 10)
  const seen = new Set()
  const out = []
  for (const s of candidates) {
    if (!hasEARS(s)) continue
    // Quitar etiqueta previa ("CRITERIOS: THE SYSTEM SHALL..." → "THE SYSTEM SHALL...")
    const clean = s.replace(/^[A-ZÁÉÍÓÚÑ\s]{2,}:\s*/, '')
    const key = clean.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      out.push(clean)
    }
  }
  return out
}

function hasNaturalPhrasing(text) {
  const patterns = [/como\s+\w+,?\s+quiero/i, /as\s+a\s+\w+,?\s+i\s+want/i]
  return patterns.some(p => p.test(text ?? ''))
}

// ─── Extract description text ─────────────────────────────────────────────────

function extractText(node) {
  if (!node) return ''
  if (typeof node === 'string') return node
  if (node.type === 'text') return node.text ?? ''
  if (node.content) return node.content.map(extractText).join(' ')
  return ''
}
// ─── Validators ──────────────────────────────────────────────────────────────

export function validateUS(ticket) {
  const errors = []
  const fields = ticket.fields ?? {}
  const description = extractText(fields.description).replace(/\s+/g, ' ').trim()
  const summary = fields.summary ?? ''

  if (!summary.trim()) errors.push('Summary (title) is required')

  // Description should have user story format
  if (!description.toLowerCase().includes('quiero') &&
      !description.toLowerCase().includes('i want')) {
    errors.push('Description should contain user story format: "Como {rol}, quiero {acción} para {beneficio}"')
  }

  // Acceptance criteria must use EARS
  const acceptanceCriteria = extractText(fields['customfield_acceptance_criteria']) || description
  if (!hasEARS(acceptanceCriteria)) {
    errors.push('Acceptance criteria must use EARS notation (THE SYSTEM SHALL, WHEN...THE SYSTEM SHALL, etc.)')
  }

  return { valid: errors.length === 0, errors }
}

export function validateBug(ticket) {
  const errors = []
  const fields = ticket.fields ?? {}
  const description = extractText(fields.description).replace(/\s+/g, ' ').trim()
  const summary = fields.summary ?? ''

  if (!summary.trim()) errors.push('Summary (title) is required')

  if (hasEARS(description)) {
    errors.push('Bug descriptions must NOT use EARS notation')
  }

  const required = [
    { key: 'Pasos', patterns: [/pasos/i, /steps/i, /reproduce/i] },
    { key: 'Comportamiento esperado', patterns: [/esperado/i, /expected/i] },
    { key: 'Comportamiento actual', patterns: [/actual/i, /behavior/i, /observed/i] },
    { key: 'Entorno', patterns: [/entorno/i, /environment/i, /env/i, /os\b/i, /browser/i] },
  ]

  for (const { key, patterns } of required) {
    if (!patterns.some(p => p.test(description))) {
      errors.push(`Missing required section: "${key}"`)
    }
  }

  return { valid: errors.length === 0, errors }
}

export function validateEpic(ticket) {
  const errors = []
  const fields = ticket.fields ?? {}
  const summary = fields.summary ?? ''

  if (!summary.trim()) errors.push('Summary (title) is required')

  if (hasNaturalPhrasing(summary)) {
    errors.push('Epic title must NOT use natural phrasing (e.g. "Como usuario...")')
  }

  const hasColon = summary.includes(':')
  if (!hasColon) {
    errors.push('Epic title should follow convention: "{Área}: {Objetivo macro}"')
  }

  return { valid: errors.length === 0, errors }
}

export function validateTask(ticket) {
  const errors = []
  const fields = ticket.fields ?? {}
  const description = extractText(fields.description)
  const summary = fields.summary ?? ''

  if (!summary.trim()) errors.push('Summary (title) is required')

  if (!description.trim()) {
    errors.push('Task description is required (technical context)')
  }

  // Check for technical context
  const hasTechContext = description.length > 50
  if (!hasTechContext) {
    errors.push('Task description must include technical context (too short)')
  }

  return { valid: errors.length === 0, errors }
}

// ─── Validate by type ─────────────────────────────────────────────────────────

export function validateTicket(ticket) {
  const typeName = ticket.fields?.issuetype?.name?.toLowerCase() ?? ''

  if (typeName.includes('story') || typeName.includes('user story')) {
    return { type: 'Story', ...validateUS(ticket) }
  }
  if (typeName.includes('bug')) {
    return { type: 'Bug', ...validateBug(ticket) }
  }
  if (typeName.includes('epic')) {
    return { type: 'Epic', ...validateEpic(ticket) }
  }
  // Dev Task, Design Task, Spike, Task → all validated as Task
  return { type: 'Task', ...validateTask(ticket) }
}

export function validateTickets(tickets) {
  return tickets.map(t => ({
    id: t.key,
    summary: t.fields?.summary ?? '',
    ...validateTicket(t),
  }))
}
