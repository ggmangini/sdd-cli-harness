// Fecha humana del proyecto. `state.json` y el ledger siguen en ISO/UTC; los
// documentos que lee el humano (CHECKPOINTS.md) usan el día local.
export function localDate(date = new Date()) {
  const value = date instanceof Date ? date : new Date(date)
  if (Number.isNaN(value.getTime())) return null
  const year = value.getFullYear()
  const month = String(value.getMonth() + 1).padStart(2, '0')
  const day = String(value.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}
