import { createHash } from 'crypto'

// Contrato puro de preguntas, compartido por el CLI (`src/state/questions.js`)
// y por el helper generado del plugin OpenCode. No importa módulos del CLI:
// el scaffold copia este archivo a `.opencode/plugins/harness-questions/`.

export const QUESTION_STATUS = Object.freeze({
  OPEN: 'open',
  ANSWERED: 'answered',
  CONSUMED: 'consumed',
  CANCELLED: 'cancelled',
})

export function normalizeQuestion(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

// Identidad de negocio: misma pregunta + mismo dueño = una sola pregunta,
// venga de state o de open_questions[].
export function questionIdentity({ question, owner = 'human' } = {}) {
  return `${normalizeQuestion(question)}\u0000${String(owner ?? 'human').trim().toLowerCase()}`
}

// Fingerprint de una pregunta persistida en state. Incluye artefacto/fuente
// para dedupe exacto; la identidad es la que evita duplicados entre canales.
export function questionFingerprint({ question, owner = 'human', artifact = null, source = 'state' } = {}) {
  return createHash('sha256')
    .update([
      normalizeQuestion(question),
      String(owner ?? ''),
      String(artifact ?? ''),
      String(source ?? ''),
    ].join('\n'), 'utf8')
    .digest('hex')
}

// Fingerprint de un formulario de plataforma (OpenCode). Incluye formId para
// enlazar created/replied/cancelled del mismo formulario.
export function questionFormFingerprint(question, formId = null) {
  return createHash('sha256')
    .update(`${normalizeQuestion(question)}\n${String(formId ?? '')}`)
    .digest('hex')
}

export function isActiveQuestionStatus(status) {
  return status === QUESTION_STATUS.OPEN || status === QUESTION_STATUS.ANSWERED
}
