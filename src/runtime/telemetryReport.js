import fsExtra from 'fs-extra'
import { join } from 'path'

const { readFile } = fsExtra

export const TELEMETRY_FILE = '.harness/telemetry/tools.jsonl'

export async function readTelemetry(cwd = process.cwd()) {
  try {
    const raw = await readFile(join(cwd, TELEMETRY_FILE), 'utf8')
    return raw.split('\n').map(line => {
      const text = line.trim()
      if (!text) return null
      try { return JSON.parse(text) } catch { return null }
    }).filter(Boolean)
  } catch {
    return []
  }
}

export function summarizeTelemetry(entries = []) {
  const summary = {
    runs: entries.length,
    queueMs: 0,
    execMs: 0,
    modelMs: 0,
    modelKnown: 0,
    byOutcome: {},
    byFailureKind: {},
    environmentBlocked: 0,
    infraError: 0,
  }
  for (const entry of entries) {
    summary.queueMs += Number(entry.queue_ms ?? 0) || 0
    summary.execMs += Number(entry.exec_ms ?? 0) || 0
    if (Number.isFinite(entry.model_ms)) {
      summary.modelMs += Number(entry.model_ms) || 0
      summary.modelKnown++
    }
    const outcome = entry.outcome ?? 'unknown'
    summary.byOutcome[outcome] = (summary.byOutcome[outcome] ?? 0) + 1
    const kind = entry.failureKind ?? entry.failure_kind ?? 'unknown'
    summary.byFailureKind[kind] = (summary.byFailureKind[kind] ?? 0) + 1
    if (entry.environmentBlocked === true || kind === 'environment_blocked') summary.environmentBlocked++
    if (entry.infraError === true) summary.infraError++
  }
  return summary
}

export function formatTelemetrySummary(summary) {
  const lines = [
    `telemetría: ${summary.runs} ejecución(es) | cola ${summary.queueMs} ms | ejecución ${summary.execMs} ms`,
  ]
  if (summary.runs > 0) {
    const kinds = Object.entries(summary.byFailureKind)
      .map(([kind, count]) => `${kind}=${count}`)
      .join(', ')
    lines.push(`resultados: ${kinds || 'sin datos'}`)
    lines.push(`entorno bloqueado: ${summary.environmentBlocked} | infra: ${summary.infraError}`)
    if (summary.modelKnown > 0) {
      lines.push(`modelo: ${summary.modelMs} ms (${summary.modelKnown} con dato)`)
    } else {
      lines.push('modelo: sin dato (el runner no emite eventos de modelo)')
    }
  }
  return lines
}
