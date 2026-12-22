import { parseJunit } from './junit.js'
import { parseJson } from './json.js'
import { parseGoJson } from './go-json.js'
import { parseTrx } from './trx.js'

export const RESULT_FORMATS = Object.freeze(['junit', 'json', 'go-json', 'trx'])

const PARSERS = {
  junit: parseJunit,
  json: parseJson,
  'go-json': parseGoJson,
  trx: parseTrx,
}

// Parsea un resultado según el formato. `junit` por defecto. Lanza si el
// formato no está soportado (no adivina).
export function parseResult(format, text) {
  const parser = PARSERS[format]
  if (!parser) throw new Error(`formato de resultado no soportado: ${format}`)
  return parser(text)
}

export { parseJunit, parseJson, parseGoJson, parseTrx }
