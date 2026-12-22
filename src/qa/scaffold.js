// Cruce impl↔matrix (puro): caza resultados inventados. Cada `tests_run` del
// impl debe nombrar un test de la matriz.
//
// El antiguo generador de scaffold Playwright (specs con `throw TODO`) se
// retiró: el contrato exige que QA escriba specs reales y que el programador no
// reciba un TODO que pueda hacer pasar el gate sin implementar.

export function findOrphanTests(implTests, matrixTests) {
  const names = new Set((matrixTests ?? []).map(t => t.name))
  return (implTests ?? []).filter(t => !names.has(t.name)).map(t => t.name)
}
