import { attr, parseDurationMs, makeTest } from './common.js'

// TRX (.NET) → tests. NO se finge como JUnit: el adapter es explícito.
// Un `<UnitTestResult>` con `testName` y `outcome` es un test; el `duration`
// viene en formato "hh:mm:ss.fffffff".
export function parseTrx(text) {
  const source = String(text ?? '')
  const out = []
  const re = /<UnitTestResult\b([^>]*?)\/?>/gi
  for (const match of source.matchAll(re)) {
    const attrs = match[1] ?? ''
    const name = attr(attrs, 'testName')
    if (!name) continue
    const outcome = String(attr(attrs, 'outcome') ?? '').toLowerCase()
    const status = /pass/.test(outcome) ? 'passed'
      : /fail|error/.test(outcome) ? 'failed'
        : 'not_run'
    out.push(makeTest({
      name,
      file: null,
      status,
      duration_ms: parseDurationMs(attr(attrs, 'duration')),
    }))
  }
  return out
}
