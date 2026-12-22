// Resultados de suite reutilizables por checks `test_result`.
// Soporta JUnit XML simple y JSON { tests: [{ name, status }] }.
function decodeXml(value) {
  return String(value ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

export function normalizeStatus(value) {
  const status = String(value ?? '').toLowerCase()
  if (['passed', 'pass', 'ok', 'success', 'succeeded'].includes(status)) return 'passed'
  if (['failed', 'fail', 'failure', 'error', 'errored'].includes(status)) return 'failed'
  if (['skipped', 'pending', 'not_run', 'todo'].includes(status)) return 'not_run'
  return 'failed'
}

export function parseJUnitXml(xml) {
  const out = new Map()
  const source = String(xml ?? '')
  const re = /<testcase\b([^>]*)>([\s\S]*?)<\/testcase>|<testcase\b([^>]*)\/>/gi
  for (const match of source.matchAll(re)) {
    const attrs = match[1] ?? match[3] ?? ''
    const body = match[2] ?? ''
    const name = /\bname\s*=\s*"([^"]*)"/i.exec(attrs)?.[1]
      ?? /\bname\s*=\s*'([^']*)'/i.exec(attrs)?.[1]
    if (!name) continue
    let status = 'passed'
    if (/<(failure|error)\b/i.test(body)) status = 'failed'
    else if (/<skipped\b/i.test(body)) status = 'not_run'
    out.set(decodeXml(name), { name: decodeXml(name), status })
  }
  return out
}

export function parseTestResults(text, format = 'junit') {
  const source = String(text ?? '')
  if (format === 'json' || /^\s*\{/.test(source)) {
    try {
      const json = JSON.parse(source)
      const tests = Array.isArray(json) ? json : (json.tests ?? json.testResults ?? [])
      const out = new Map()
      for (const test of tests) {
        const name = String(test?.name ?? test?.title ?? '').trim()
        if (!name) continue
        out.set(name, { name, status: normalizeStatus(test?.status ?? test?.outcome) })
      }
      if (out.size > 0) return out
    } catch { /* cae a JUnit */ }
  }
  return parseJUnitXml(source)
}

export function suiteResultsMap(input) {
  if (input instanceof Map) return input
  if (Array.isArray(input)) {
    return new Map(input
      .filter(item => item?.name)
      .map(item => [String(item.name), { name: String(item.name), status: normalizeStatus(item.status) }]))
  }
  if (input && typeof input === 'object') {
    return new Map(Object.entries(input).map(([name, value]) => [
      name,
      typeof value === 'string'
        ? { name, status: normalizeStatus(value) }
        : { name, status: normalizeStatus(value?.status) },
    ]))
  }
  return new Map()
}
