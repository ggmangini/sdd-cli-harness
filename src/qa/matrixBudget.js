import { testCheckCommands } from './matrixChecks.js'

// Presupuesto explícito y opcional de matriz (A-02). No reemplaza las reglas
// existentes (máx. tests por artefacto); avisa/ bloquea cuando el proyecto
// declara límites para evitar matrices desproporcionadas al cambio.
export function matrixBudgetIssues(qaMatrix = {}, budget = {}) {
  const issues = []
  if (!budget || typeof budget !== 'object') return issues
  const automated = Array.isArray(qaMatrix?.automated_tests) ? qaMatrix.automated_tests : []
  const manual = Array.isArray(qaMatrix?.manual_tests) ? qaMatrix.manual_tests : []
  const all = [...automated, ...manual]
  const maxChecksPerTest = Number(budget.max_checks_per_test)
  const maxChecksPerArtifact = Number(budget.max_checks_per_artifact)
  if (Number.isFinite(maxChecksPerTest) && maxChecksPerTest > 0) {
    for (const test of all) {
      const name = String(test?.name ?? 'sin-nombre')
      const count = testCheckCommands(test).length
      if (count > maxChecksPerTest) {
        issues.push(`qa_matrix.json: "${name}" tiene ${count} checks (presupuesto max_checks_per_test=${maxChecksPerTest}); consolidá o justificá con waiver.`)
      }
    }
  }
  if (Number.isFinite(maxChecksPerArtifact) && maxChecksPerArtifact > 0) {
    const byArtifact = new Map()
    for (const test of automated) {
      const artifact = String(test?.artifact ?? '').trim() || '(global)'
      const count = testCheckCommands(test).length
      byArtifact.set(artifact, (byArtifact.get(artifact) ?? 0) + count)
    }
    for (const [artifact, count] of byArtifact) {
      if (count > maxChecksPerArtifact) {
        issues.push(`qa_matrix.json: artefacto "${artifact}" acumula ${count} checks (presupuesto max_checks_per_artifact=${maxChecksPerArtifact}); consolidá en menos tests/checks.`)
      }
    }
  }
  return issues
}
