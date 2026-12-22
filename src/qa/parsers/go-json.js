import { parseDurationMs, makeTest } from './common.js'

// `go test -json` = JSON Lines. Cada línea con `Action` y `Test` describe un
// evento; pass/fail/skip cierran el test. Los eventos de paquete (sin Test) se
// ignoran. Ej: {"Action":"pass","Test":"TestFoo","Elapsed":0.01}
export function parseGoJson(text) {
  const out = []
  const seen = new Map()
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed[0] !== '{') continue
    let event
    try { event = JSON.parse(trimmed) } catch { continue }
    const name = event?.Test
    if (!name) continue
    const action = String(event?.Action ?? '').toLowerCase()
    if (!['pass', 'fail', 'skip'].includes(action)) continue
    const status = action === 'pass' ? 'passed' : action === 'skip' ? 'not_run' : 'failed'
    const file = event?.Package ? `${String(event.Package).replace(/\\/g, '/')}` : null
    seen.set(name, makeTest({
      name,
      file,
      status,
      duration_ms: parseDurationMs(event?.Elapsed),
    }))
  }
  for (const test of seen.values()) out.push(test)
  return out
}
