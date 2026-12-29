// Validación de `probe_plan`: no alcanza con prosa genérica. Para live-db debe
// indicar una verificación read-only concreta del schema físico.

const GENERIC_RE = /^(?:n\/?a|none|todo|tbd|pendiente|ok|si|sí|ver|revisar|probar|validar|se\s+probar[aá]|se\s+verificar[aá]|a\s+definir)[\s.!?]*$/i
const DB_SCHEMA_RE = /\b(?:select|information_schema|pg_catalog|pg_class|pg_namespace|pg_constraint|pg_attribute|pg_indexes|pragma|show\s+(?:columns|tables)|describe|table_name|column_name|constraint|system\.tables|sqlite_master|qa\.introspection(?:\.command|\.mcp)?|schema)\b|\\d\s+\S+|\bmcp\b[^\n]*(?:metadata|schema|read[- ]?only|tool)/i

export function probePlanIssues(test = {}, { type = null } = {}) {
  const raw = test?.probe_plan
  if (raw === undefined || raw === null || String(raw).trim() === '') return []
  const plan = String(raw).trim()
  const issues = []
  if (plan.length < 20 || GENERIC_RE.test(plan)) {
    issues.push('probe_plan demasiado genérico: describí el comando read-only concreto y qué se verifica')
  }
  const checkType = type ?? String(test?.type ?? '')
  if (checkType === 'live-db' && !DB_SCHEMA_RE.test(plan)) {
    issues.push('probe_plan de live-db debe indicar una verificación read-only del schema físico (pg_class/information_schema/columnas/constraints/tabla)')
  }
  return issues
}
