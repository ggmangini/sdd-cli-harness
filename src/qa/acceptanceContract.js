// Contrato de aceptación de la matriz. No convierte a la matriz en un gate de
// apariencia: solo exige que un test declarado como aceptación tenga una base
// explícita (EARS, seguridad o invariante) y que un test estático explique por
// qué no puede ejercitar comportamiento.
const BASES = new Set(['requirement', 'security', 'invariant'])

function refs(value) {
  return Array.isArray(value) ? value.map(String).filter(Boolean) : []
}

function meaningfulStaticReason(value) {
  const text = String(value ?? '').trim()
  if (!text || text.length < 8) return false
  return !/^(n\/?a|none|todo|tbd|pendiente|porque s[i?]|sin raz[o?]n|no aplica|-+|\?+)$/i.test(text)
}

export function acceptanceContractIssues(test = {}, name = 'sin-nombre', { contractMode = 'legacy' } = {}) {
  const errors = []
  const basis = test?.basis
  if (contractMode === 'strict' && !basis) {
    errors.push(`qa_matrix.json: "${name}" no declara "basis" (requirement|security|invariant).`)
  }
  if (basis !== undefined && !BASES.has(basis)) {
    errors.push(`qa_matrix.json: "${name}" tiene basis inválido (${basis}). Usa requirement|security|invariant.`)
  }
  if (basis === 'requirement') {
    const covers = refs(test?.covers)
    const source = refs(test?.source)
    if (covers.length === 0 && source.length === 0) {
      errors.push(`qa_matrix.json: "${name}" basis=requirement requiere covers/source R{n}.`)
    }
  }
  if (basis === 'security') {
    const source = refs(test?.source)
    if (source.length === 0) {
      errors.push(`qa_matrix.json: "${name}" basis=security requiere source (R/DA/policy).`)
    }
  }
  if (basis === 'invariant') {
    const source = refs(test?.source)
    if (source.length === 0) {
      errors.push(`qa_matrix.json: "${name}" basis=invariant requiere source (DA/convención).`)
    }
  }
  // Solo se exige para matrices nuevas que ya declaran `basis`. Las matrices
  // legacy siguen funcionando; el objetivo es que un test estático nuevo no se
  // oculte detrás de "existe el archivo".
  if (basis === 'requirement' && test?.type === 'static' && !meaningfulStaticReason(test?.static_reason)) {
    errors.push(`qa_matrix.json: "${name}" es static y no declara un static_reason válido.`)
  }
  if (test?.supersedes !== undefined) {
    if (!Array.isArray(test.supersedes) || test.supersedes.some(ref => typeof ref !== 'string' || !ref.trim())) {
      errors.push(`qa_matrix.json: "${name}" supersedes debe ser un array de IDs de TC.`)
    }
  }
  return errors
}

export const RESULT_KINDS = new Set([
  'state', 'response', 'threshold', 'security', 'coverage', 'behavior', 'manual',
])

const GENERIC_RESULT_RE = /^(exit\s*(code\s*)?0|ok|okay|pass|passed|success|successful|funciona|works|sin\s+errores|n\/?a|todo|tbd)$/i

import { entryIsMutating, testIsMutating } from './checkEffects.js'

function isMutating(test = {}, entries = []) {
  return testIsMutating(test, entries)
}

// Contrato de resultado (modo strict): el test declara el resultado observable
// y, si muta estado, un check `verify` read-only. El comando es instrumento.
export function resultContractIssues(test = {}, name = 'sin-nombre', {
  contractMode = 'legacy',
  entries = [],
  automated = false,
} = {}) {
  if (contractMode !== 'strict') return []
  const errors = []
  const result = String(test?.result ?? '').trim()
  if (!result) {
    errors.push(`qa_matrix.json: "${name}" no declara "result" (resultado observable).`)
  } else if (GENERIC_RESULT_RE.test(result)) {
    errors.push(`qa_matrix.json: "${name}" usa un resultado genérico ("${result}"); describe el estado/respuesta esperado.`)
  }

  const kind = String(test?.result_kind ?? '').trim()
  if (!kind) {
    errors.push(`qa_matrix.json: "${name}" no declara "result_kind".`)
  } else if (!RESULT_KINDS.has(kind)) {
    errors.push(`qa_matrix.json: "${name}" tiene result_kind inválido (${kind}).`)
  } else if (['security', 'coverage'].includes(kind) && !String(test?.result_threshold ?? '').trim()) {
    errors.push(`qa_matrix.json: "${name}" es ${kind} y no declara "result_threshold".`)
  }

  if (automated && kind === 'manual') {
    errors.push(`qa_matrix.json: "${name}" es automated pero declara result_kind=manual; usá manual_tests.`)
  }

  if (automated && isMutating(test, entries)) {
    const verify = entries.filter(entry => entry?.kind === 'verify')
    if (verify.length === 0) {
      errors.push(
        `qa_matrix.json: "${name}" muta estado y no tiene un check "kind": "verify" read-only.`
      )
    } else if (verify.some(entry => entryIsMutating(entry))) {
      errors.push(
        `qa_matrix.json: "${name}" declara un check verify que muta estado; verify debe ser read-only.`
      )
    }
  }

  return errors
}

export function acceptanceContractReport(qaMatrix = {}, { contractMode = 'legacy' } = {}) {
  const tests = [
    ...(qaMatrix?.automated_tests ?? []).map(test => ({ ...test, category: 'automated' })),
    ...(qaMatrix?.manual_tests ?? []).map(test => ({ ...test, category: 'manual' })),
  ]
  return tests.map(test => ({
    name: test.name ?? 'sin-nombre',
    category: test.category,
    basis: test.basis ?? null,
    source: refs(test.source),
    covers: refs(test.covers),
    static: test.type === 'static',
    static_reason: String(test.static_reason ?? '').trim() || null,
    issues: acceptanceContractIssues(test, test.name ?? 'sin-nombre', { contractMode }),
  }))
}
