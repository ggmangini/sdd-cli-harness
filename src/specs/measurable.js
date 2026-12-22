// Una afirmación es medible cuando incluye una magnitud, umbral o unidad.
// Gate docs exige source + measured_at para estos literales; sin fuente no se
// aprueba el spec (queda como open question).
export const MEASURABLE_RE = new RegExp([
  '\\b\\d+(?:\\.\\d+)?\\s*(?:%|ms|s|seg|segundos|min|minutos|h|horas|kb|mb|gb|tb|req|requests|rps|qps|usuarios|users|registros|rows|items|veces)\\b',
  '(?:<=|>=|<|>)\\s*\\d+',
  '\\b(?:máximo|max|mínimo|min|menos de|más de|al menos)\\s+\\d+',
].join('|'), 'i')

export function isMeasurableStatement(text) {
  return MEASURABLE_RE.test(String(text ?? ''))
}
