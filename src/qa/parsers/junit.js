import { attr, decodeXml, makeTest } from './common.js'

// JUnit XML → [{ id, name, file, status, duration_ms, failure }].
export function parseJunit(text) {
  const source = String(text ?? '')
  const out = []
  const re = /<testcase\b([^>]*?)\/>|<testcase\b([^>]*)>([\s\S]*?)<\/testcase>/gi
  for (const match of source.matchAll(re)) {
    const attrs = match[1] ?? match[2] ?? ''
    const body = match[3] ?? ''
    const name = attr(attrs, 'name')
    if (!name) continue
    const file = attr(attrs, 'file') ?? attr(attrs, 'classname')
    const time = attr(attrs, 'time')
    let status = 'passed'
    if (/<(failure|error)\b/i.test(body)) status = 'failed'
    else if (/<skipped\b/i.test(body)) status = 'not_run'
    const failMatch = /<(failure|error)\b[^>]*>([\s\S]*?)<\/(?:failure|error)>/i.exec(body)
    out.push(makeTest({
      name,
      file,
      status,
      duration_ms: time != null ? Math.round(Number(time) * 1000) : null,
      failure: failMatch ? decodeXml(failMatch[2]).trim() : null,
    }))
  }
  return out
}
