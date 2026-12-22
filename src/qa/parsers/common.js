// Helpers compartidos por los parsers de resultados.

export function decodeXml(value) {
  return String(value ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

// Devuelve el atributo `name` de una cadena de atributos XML (comilla simple o
// doble). null si no existe.
export function attr(attrs, name) {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i')
  const m = re.exec(String(attrs ?? ''))
  return m ? decodeXml(m[1] ?? m[2] ?? '') : null
}

export function normalizeStatus(value) {
  const status = String(value ?? '').toLowerCase().trim()
  if (['passed', 'pass', 'ok', 'success', 'succeeded', 'test-passed'].includes(status)) return 'passed'
  if (['failed', 'fail', 'failure', 'error', 'errored', 'test-failed'].includes(status)) return 'failed'
  if (['skipped', 'pending', 'not_run', 'todo', 'notexecuted', 'not-executed', 'ignored', 'disabled'].includes(status)) return 'not_run'
  return 'failed'
}

// Duración a ms. Acepta segundos decimales ("1.234"), "hh:mm:ss.fffffff"
// (TRX) y ISO-8601 ("PT1.234S"). null si no se puede interpretar.
export function parseDurationMs(value) {
  const text = String(value ?? '').trim()
  if (!text) return null
  if (/^PT/i.test(text)) {
    const m = /PT(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?/i.exec(text)
    if (!m) return null
    const h = Number(m[1] ?? 0)
    const min = Number(m[2] ?? 0)
    const s = Number(m[3] ?? 0)
    return Math.round(((h * 60 + min) * 60 + s) * 1000)
  }
  if (/^\d+:\d+:\d+(\.\d+)?$/.test(text)) {
    const [h, min, rest] = text.split(':')
    return Math.round((Number(h) * 3600 + Number(min) * 60 + Number(rest)) * 1000)
  }
  const n = Number(text)
  if (!Number.isFinite(n) || n < 0) return null
  // Convención JUnit: segundos. Convención go-json: Elapsed ya en segundos.
  return Math.round(n * 1000)
}

export function makeTest({ name, file = null, status, duration_ms = null, failure = null }) {
  const cleanName = String(name ?? '').trim()
  const cleanFile = file ? String(file).replace(/\\/g, '/') : null
  return {
    id: cleanFile ? `${cleanFile}::${cleanName}` : cleanName,
    name: cleanName,
    file: cleanFile,
    status: normalizeStatus(status),
    duration_ms: Number.isFinite(duration_ms) ? duration_ms : null,
    failure: failure ? String(failure).trim().slice(0, 500) : null,
  }
}
