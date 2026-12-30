// Contrato de findings del reviewer. Acepta strings legacy (blocking) y
// objetos con severidad. El CLI normaliza para mostrar y para decidir.
//
// `object` separa "esto es un defecto del producto" de "esto es un límite del
// propio reviewer". `impact` decide si bloquea el veredicto; un límite de
// proceso no debe bloquear el producto por el solo hecho de ser `blocking`.
export const FINDING_SEVERITIES = ['blocking', 'risk']
export const FINDING_OBJECTS = ['product', 'process', 'contract', 'tooling', 'docs']
export const FINDING_IMPACTS = ['blocks_verdict', 'conditions_interpretation', 'informational']

function normalizeObject(value) {
  return FINDING_OBJECTS.includes(value) ? value : 'product'
}

function normalizeImpact(value, object, severity) {
  if (FINDING_IMPACTS.includes(value)) return value
  if (object !== 'product') {
    return severity === 'blocking' ? 'conditions_interpretation' : 'informational'
  }
  return severity === 'blocking' ? 'blocks_verdict' : 'conditions_interpretation'
}

export function normalizeFinding(finding) {
  if (typeof finding === 'string') {
    return {
      severity: 'blocking',
      object: 'product',
      impact: 'blocks_verdict',
      description: finding.trim(),
      legacy: true,
    }
  }
  if (!finding || typeof finding !== 'object') {
    return {
      severity: 'blocking',
      object: 'product',
      impact: 'blocks_verdict',
      description: String(finding ?? ''),
      legacy: true,
    }
  }
  const severity = finding.severity === 'risk' ? 'risk' : 'blocking'
  const object = normalizeObject(finding.object)
  return {
    ...finding,
    severity,
    object,
    impact: normalizeImpact(finding.impact, object, severity),
    description: String(finding.description ?? finding.finding ?? finding.summary ?? '').trim(),
  }
}

export function normalizeFindings(review = {}) {
  return (Array.isArray(review?.findings) ? review.findings : []).map(normalizeFinding)
}

export function blockingFindings(review = {}) {
  return normalizeFindings(review).filter(f =>
    f.severity === 'blocking' && f.impact === 'blocks_verdict'
  )
}

export function riskFindings(review = {}) {
  return normalizeFindings(review).filter(f => f.severity === 'risk')
}

export function limitations(review = {}) {
  return (Array.isArray(review?.limitations) ? review.limitations : []).map(item => ({
    description: String(item.description ?? item.finding ?? '').trim(),
    impact: FINDING_IMPACTS.includes(item.impact) ? item.impact : 'conditions_interpretation',
  }))
}

export function processFindings(review = {}) {
  return normalizeFindings(review).filter(f => f.object !== 'product')
}

export function formatFinding(finding) {
  const f = normalizeFinding(finding)
  const id = f.id ? `${f.id} ` : ''
  const requirement = f.requirement ? ` (${f.requirement})` : ''
  const scope = f.object !== 'product' ? ` {${f.object}}` : ''
  return `[${f.severity}] ${id}${f.description}${requirement}${scope}`
}

const PATH_RE = /(?:^|[\s`'"(])((?:[\w.-]+\/)*[\w.-]+\.(?:js|mjs|cjs|ts|tsx|jsx|md|json|yml|yaml|sql|py|go|java|rb|php|cs|sh|ps1|toml|ini|cfg))(?::\d+(?::\d+)?)?/gi

function normalizePath(path) {
  return String(path ?? '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .replace(/:\d+(?::\d+)?$/, '')
    .trim()
}

export function findingPaths(finding) {
  const text = [
    finding?.evidence,
    finding?.description,
    finding?.action,
  ].filter(Boolean).join(' ')
  const paths = []
  for (const match of text.matchAll(PATH_RE)) {
    const path = normalizePath(match[1])
    if (!path || path.includes('://')) continue
    paths.push(path)
  }
  return [...new Set(paths)]
}

export function reviewScopePaths(featureId, impl = {}) {
  const files = (Array.isArray(impl?.files_modified) ? impl.files_modified : [])
    .map(normalizePath)
    .filter(Boolean)
  return [
    ...files,
    `progress/${featureId}/`,
    'docs/architecture.md',
  ]
}

function inScope(path, scope) {
  return scope.some(item => item.endsWith('/')
    ? path === item.slice(0, -1) || path.startsWith(item)
    : path === item)
}

// Un finding blocking debe apoyarse en un archivo del ticket, en specs/matriz
// o en una decisión arquitectónica. Un reporte externo o el código interno del
// CLI no pueden bloquear el ticket por sí solos. Si el reviewer no cita paths,
// no se inventa un veredicto: se deja pasar (el rubric humano decide).
// Los hallazgos de proceso/contrato no se evalúan contra el scope del producto.
export function reviewScopeIssues(review = {}, { featureId, impl = null } = {}) {
  if (!featureId || !Array.isArray(impl?.files_modified) || impl.files_modified.length === 0) {
    return []
  }
  const scope = reviewScopePaths(featureId, impl)
  const issues = []
  for (const finding of blockingFindings(review).filter(f => f.object === 'product')) {
    const paths = findingPaths(finding)
    if (paths.length === 0) continue
    const grounded = /^(R\d|DA-\d{3})/.test(String(finding.requirement ?? '').trim())
    if (grounded) continue
    const own = paths.filter(path => inScope(path, scope))
    if (own.length > 0) continue
    issues.push(
      `finding blocking fuera de review_scope (${paths.join(', ')}); ` +
      `solo pueden bloquear archivos de impl.files_modified, specs/matriz o una DA explícita`
    )
  }
  return issues
}
