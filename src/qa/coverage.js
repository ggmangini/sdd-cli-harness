import { declaredCovers, extractTestRequirementRefs } from './artifactValidator.js'
import fsExtra from 'fs-extra'
import { join } from 'path'

const { readFile } = fsExtra

export { CHECK_TYPES, inferCheckType } from './checkType.js'
import { CHECK_TYPES, LIVE_TYPES, inferCheckType } from './checkType.js'
import { behavioralCoverage } from './behavioralCoverage.js'

function requirementSort(a, b) {
  const ma = /^R(\d+)\.(\d+)$/.exec(a)
  const mb = /^R(\d+)\.(\d+)$/.exec(b)
  if (!ma || !mb) return a.localeCompare(b)
  return Number(ma[1]) - Number(mb[1]) || Number(ma[2]) - Number(mb[2])
}

export function coverageByRequirement(qaMatrix = {}) {
  const map = new Map()
  const add = (test, manual) => {
    const type = inferCheckType(test, { manual })
    const declared = declaredCovers(test)
    const refs = declared.length > 0 ? declared : (manual ? extractTestRequirementRefs(test) : [])
    for (const ref of refs) {
      if (!map.has(ref)) map.set(ref, [])
      map.get(ref).push({ name: String(test?.name ?? 'sin-nombre'), type })
    }
  }
  for (const test of qaMatrix?.automated_tests ?? []) add(test, false)
  for (const test of qaMatrix?.manual_tests ?? []) add(test, true)

  return [...map.entries()]
    .sort(([a], [b]) => requirementSort(a, b))
    .map(([requirement, tests]) => {
      const types = new Set(tests.map(test => test.type))
      return {
        requirement,
        tests,
        types: [...types],
        staticOnly: types.size > 0 && [...types].every(type => type === 'static'),
        manualOnly: types.size > 0 && [...types].every(type => type === 'manual'),
        live: [...types].some(type => LIVE_TYPES.has(type)),
      }
    })
}

export function coverageSummary(qaMatrix = {}) {
  const automated = qaMatrix?.automated_tests ?? []
  const manual = qaMatrix?.manual_tests ?? []
  const counts = Object.fromEntries(CHECK_TYPES.map(type => [type, 0]))
  for (const test of automated) counts[inferCheckType(test)]++
  for (const test of manual) counts[inferCheckType(test, { manual: true })]++

  const requirements = coverageByRequirement(qaMatrix)
  const staticOnly = requirements.filter(row => row.staticOnly)
  const manualOnly = requirements.filter(row => row.manualOnly)
  const live = requirements.filter(row => row.live)
  const behavior = behavioralCoverage(qaMatrix)
  return {
    counts,
    requirements,
    staticOnly,
    manualOnly,
    live,
    behavioralGaps: behavior.gaps,
    waived: behavior.waived,
    nonBehavioral: behavior.nonBehavioral,
    legacy: behavior.legacy,
    automatedCount: automated.length,
    manualCount: manual.length,
    liveCoveragePercent: requirements.length === 0
      ? 0
      : Math.round((live.length / requirements.length) * 100),
  }
}

// ─── Coverage de código (M20.3) ─────────────────────────────────────────────
// Formatos: lcov, cobertura, jacoco, json-summary. Aditivo: sirve para
// threshold y reporte; nunca omite tests.

function coveragePct(covered, total) {
  const c = Number(covered)
  const t = Number(total)
  if (!Number.isFinite(c) || !Number.isFinite(t) || t <= 0) return { covered: null, total: null, pct: null }
  return { covered: c, total: t, pct: Math.round((c / t) * 100) }
}

function fromSummary(summary) {
  if (!summary || typeof summary !== 'object') return { covered: null, total: null, pct: null }
  return {
    covered: Number.isFinite(Number(summary.covered)) ? Number(summary.covered) : null,
    total: Number.isFinite(Number(summary.total)) ? Number(summary.total) : null,
    pct: Number.isFinite(Number(summary.pct)) ? Math.round(Number(summary.pct)) : null,
  }
}

export function parseCoverageText(text, format = 'lcov') {
  const source = String(text ?? '')
  if (format === 'lcov') {
    let lf = 0, lh = 0, brf = 0, brh = 0, fnf = 0, fnh = 0
    for (const line of source.split(/\r?\n/)) {
      const m = /^(LF|LH|BRF|BRH|FNF|FNH):(\d+)\s*$/.exec(line.trim())
      if (!m) continue
      const n = Number(m[2])
      if (m[1] === 'LF') lf += n
      else if (m[1] === 'LH') lh += n
      else if (m[1] === 'BRF') brf += n
      else if (m[1] === 'BRH') brh += n
      else if (m[1] === 'FNF') fnf += n
      else if (m[1] === 'FNH') fnh += n
    }
    return { format: 'lcov', lines: coveragePct(lh, lf), branches: coveragePct(brh, brf), functions: coveragePct(fnh, fnf) }
  }
  if (format === 'json-summary') {
    const json = JSON.parse(source)
    const total = json.total ?? {}
    return {
      format: 'json-summary',
      lines: fromSummary(total.lines),
      branches: fromSummary(total.branches),
      functions: fromSummary(total.functions),
      statements: fromSummary(total.statements),
    }
  }
  if (format === 'cobertura') {
    const m = /<coverage\b[^>]*?line-rate="([\d.]+)"/i.exec(source)
    const rate = m ? Number(m[1]) : null
    return {
      format: 'cobertura',
      lines: rate != null ? { covered: null, total: null, pct: Math.round(rate * 100) } : null,
    }
  }
  if (format === 'jacoco') {
    let line = null
    // El total del reporte es el último <counter type="LINE">.
    for (const match of source.matchAll(/<counter\b([^>]*)\/?>/gi)) {
      const attrs = match[1]
      if (!/type="LINE"/i.test(attrs)) continue
      const missed = Number((/missed="(\d+)"/i.exec(attrs) ?? [])[1] ?? NaN)
      const covered = Number((/covered="(\d+)"/i.exec(attrs) ?? [])[1] ?? NaN)
      if (Number.isFinite(missed) && Number.isFinite(covered)) {
        line = { covered, total: missed + covered, pct: Math.round((covered / (missed + covered)) * 100) }
      }
    }
    return { format: 'jacoco', lines: line }
  }
  throw new Error(`formato de coverage no soportado: ${format}`)
}

// Wrapper: lee de `text` o de `file` (relativo a cwd) y parsea.
export async function parseCoverage({ cwd = process.cwd(), file = null, text = null, format = 'lcov' } = {}) {
  const source = text != null ? text : (file ? await readFile(join(cwd, file), 'utf8') : '')
  return parseCoverageText(source, format)
}
