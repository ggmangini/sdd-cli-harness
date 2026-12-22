import fsExtra from 'fs-extra'
import { join } from 'path'

const { readdir, readFile } = fsExtra

// Métricas derivadas del ledger (M27.3). No son verdad paralela: se calculan
// bajo demanda desde `progress/<ticket>/execution.jsonl`.
export async function collectMetrics(cwd = process.cwd()) {
  const tickets = await readdir(join(cwd, 'progress'), { withFileTypes: true }).catch(() => [])
  const metrics = {
    suites: 0,
    suiteRuns: 0,
    testExecutions: 0,
    qualityRuns: 0,
    gateRuns: 0,
    tickets: 0,
    byTicket: {},
  }
  for (const entry of tickets) {
    if (!entry.isDirectory()) continue
    let raw = ''
    try {
      raw = await readFile(join(cwd, 'progress', entry.name, 'execution.jsonl'), 'utf8')
    } catch { continue }
    const entries = raw.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(line => {
      try { return JSON.parse(line) } catch { return null }
    }).filter(Boolean)
    const suites = entries.filter(e => e.kind === 'suite')
    const acceptance = entries.filter(e => e.kind === 'acceptance')
    const quality = entries.filter(e => e.kind === 'quality')
    // Un gate_run_id agrupa las entradas de una misma corrida; el conteo de
    // ids únicos distingue dos corridas del mismo gate.
    const gateRuns = new Set(entries.map(e => e.gate_run_id).filter(Boolean)).size
    metrics.tickets++
    metrics.suites += suites.length
    metrics.suiteRuns += suites.length
    metrics.testExecutions += acceptance.length
    metrics.qualityRuns += quality.length
    metrics.gateRuns += gateRuns
    metrics.byTicket[entry.name] = {
      suites: suites.length,
      acceptance: acceptance.length,
      quality: quality.length,
      gateRuns,
    }
  }
  return metrics
}
