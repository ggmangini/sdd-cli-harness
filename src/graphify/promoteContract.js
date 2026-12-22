// Contrato único de `promote`/`core-template`. Help, receta, error y docs
// deben hablar de la misma forma para no volver a divergir.
export const PROMOTE_USAGE = 'harness promote <artefacto> --category <tipo>'
export const PROMOTE_ALIAS = 'harness promote <artefacto>.core.md --category <tipo>'
export const PROMOTE_CONTRACT =
  'El artefacto es el entregable; el .core.md hermano es su metadata. ' +
  'También se acepta pasar el .core.md directamente.'

export function promoteUsage(category = '<tipo>') {
  return `harness promote <artefacto> --category ${category}`
}

export function promoteHelp(category = '<tipo>') {
  return [
    PROMOTE_CONTRACT,
    `Canónico: ${promoteUsage(category)}`,
    `Alias:    ${PROMOTE_ALIAS.replace('<tipo>', category)}`,
  ].join('\n')
}
