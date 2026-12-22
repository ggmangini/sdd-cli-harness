import { parseDurationMs, makeTest } from './common.js'

// JSON genérico → tests. Acepta { tests }, { testResults }, array, y las formas
// comunes de Jest/Vitest (testResults[].assertionResults).
export function parseJson(text) {
  let json
  try {
    json = JSON.parse(String(text ?? ''))
  } catch {
    return []
  }
  const out = []
  const push = (raw) => {
    const name = String(raw?.name ?? raw?.title ?? raw?.fullName ?? '').trim()
    if (!name) return
    out.push(makeTest({
      name,
      file: raw?.file ?? raw?.filePath ?? null,
      status: raw?.status ?? raw?.outcome,
      // `duration_ms` ya viene en ms; `duration`/`time` se interpretan como segundos.
      duration_ms: raw?.duration_ms != null
        ? (Number.isFinite(Number(raw.duration_ms)) ? Number(raw.duration_ms) : parseDurationMs(raw.duration_ms))
        : parseDurationMs(raw?.duration ?? raw?.time),
      failure: raw?.failure ?? raw?.failureMessage ?? null,
    }))
  }
  if (Array.isArray(json)) {
    for (const t of json) push(t)
    return out
  }
  const direct = json.tests ?? json.testResults
  if (Array.isArray(direct)) {
    for (const t of direct) {
      // Jest/Vitest: assertionResults anidados.
      if (Array.isArray(t?.assertionResults)) {
        for (const a of t.assertionResults) push({ ...a, file: t.name ?? t.file ?? a.file })
      } else {
        push(t)
      }
    }
  }
  return out
}
