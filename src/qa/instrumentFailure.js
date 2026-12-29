// Detecta errores de instrumento (script/SQL del check mal escrito) que no
// deben atribuirse al producto ni esperar timeouts largos. Devuelve una firma
// estable para deduplicar/saltar checks repetidos.

const SQLSTATE_RE = /\b(42846|42P01|42703|42601|22P02|42804|42P02|42704|3F000)\b/

const MESSAGE_PATTERNS = [
  { re: /cannot\s+(?:cast|coerce)|cannot\s+be\s+cast|no\s+se\s+puede\s+convertir/i, sqlstate: '42846' },
  { re: /column\s+["'][^"']+["']\s+does\s+not\s+exist|columna\s+["'][^"']+["']\s+no\s+existe/i, sqlstate: '42703' },
  { re: /relation\s+["'][^"']+["']\s+does\s+not\s+exist|relaci[oó]n\s+["'][^"']+["']\s+no\s+existe/i, sqlstate: '42P01' },
  { re: /syntax\s+error\s+at\s+or\s+near|error\s+de\s+sintaxis\s+en\s+o\s+cerca\s+de/i, sqlstate: '42601' },
  { re: /invalid\s+input\s+syntax\s+for\s+type|entrada\s+inv[aá]lida\s+para\s+el\s+tipo/i, sqlstate: '22P02' },
  { re: /operator\s+does\s+not\s+exist|el\s+operador\s+no\s+existe/i, sqlstate: '42883' },
]

export function instrumentFailureSignature(output = '') {
  const text = String(output ?? '')
  if (!text) return null
  const sqlstate = text.match(SQLSTATE_RE)
  if (sqlstate) return `sqlstate:${sqlstate[1]}`
  for (const pattern of MESSAGE_PATTERNS) {
    if (pattern.re.test(text)) return `sqlstate:${pattern.sqlstate}`
  }
  return null
}

export function isInstrumentFailureOutput(output = '') {
  return Boolean(instrumentFailureSignature(output))
}
