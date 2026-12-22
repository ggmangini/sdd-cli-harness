import { inferCheckType, LIVE_TYPES } from './checkType.js'

const REQUIREMENT_REF_RE = /\bR\d+(?:\.\d+)?\b/g

function refs(value) {
  if (Array.isArray(value)) return value.map(String)
  return String(value ?? '').split(/[,\s]+/)
}

function coversOf(test) {
  return [...new Set((refs(test?.covers).join('\n').match(REQUIREMENT_REF_RE) ?? []))]
}

function sortRequirements(a, b) {
  const ma = /^R(\d+)\.(\d+)$/.exec(a)
  const mb = /^R(\d+)\.(\d+)$/.exec(b)
  if (!ma || !mb) return a.localeCompare(b)
  return Number(ma[1]) - Number(mb[1]) || Number(ma[2]) - Number(mb[2])
}

function testInfo(test, manual) {
  const type = inferCheckType(test, { manual })
  const basis = test?.basis ?? null
  return {
    name: String(test?.name ?? 'sin-nombre'),
    basis,
    type,
    staticReason: String(test?.static_reason ?? '').trim(),
    live: LIVE_TYPES.has(type),
    static: type === 'static',
    manual: type === 'manual',
  }
}

// Separa cobertura conductual de cobertura no conductual. No borra ni
// descalifica estáticos de seguridad/invariantes: solo detecta un requisito
// de comportamiento cubierto únicamente por estáticos sin justificación.
export function behavioralCoverage(qaMatrix = {}) {
  const map = new Map()
  const add = (test, manual) => {
    const info = testInfo(test, manual)
    for (const requirement of coversOf(test)) {
      if (!map.has(requirement)) map.set(requirement, [])
      map.get(requirement).push(info)
    }
  }
  for (const test of qaMatrix?.automated_tests ?? []) add(test, false)
  for (const test of qaMatrix?.manual_tests ?? []) add(test, true)

  const requirements = [...map.entries()]
    .sort(([a], [b]) => sortRequirements(a, b))
    .map(([requirement, tests]) => {
      const hasLive = tests.some(test => test.live)
      const hasManual = tests.some(test => test.manual)
      const hasBasis = tests.some(test => Boolean(test.basis))
      const nonBehavioral = tests.length > 0 && tests.every(test =>
        test.basis === 'security' || test.basis === 'invariant'
      )
      const behavioral = tests.filter(test => test.basis === 'requirement' || !test.basis)
      const staticBehavioral = behavioral.filter(test => test.static)
      const missingReason = staticBehavioral.filter(test => !test.staticReason)
      const waived = staticBehavioral.length > 0 && missingReason.length === 0
      // Un requisito de comportamiento no se considera cubierto solo por
      // checks static, aunque tengan static_reason: hace falta vivo/manual.
      const gap = !hasLive && !hasManual && behavioral.length > 0 &&
        staticBehavioral.length > 0
      return {
        requirement,
        tests,
        hasLive,
        hasManual,
        hasBasis,
        nonBehavioral,
        behavioral,
        staticBehavioral,
        missingReason,
        waived,
        gap,
        legacy: !hasBasis,
      }
    })

  return {
    requirements,
    gaps: requirements.filter(row => row.gap),
    waived: requirements.filter(row => row.waived),
    nonBehavioral: requirements.filter(row => row.nonBehavioral),
    legacy: requirements.filter(row => row.legacy),
    manualOnly: requirements.filter(row => row.hasManual && !row.hasLive),
  }
}
