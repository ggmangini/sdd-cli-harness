// Contrato de reutilización y refactor.
//
// Reutilizar no es "copiar algo parecido y adaptarlo". Los modos son:
//   reference        llamar/importar lo existente sin tocarlo
//   extend-in-place  modificar el existente, sin duplicarlo
//   extract-common   unificar duplicados y actualizar call sites
//   new              no existe algo que sirva, con evidencia
//
// El CLI valida declaraciones y coherencia; no intenta probar equivalencia
// semántica ni parsear lenguajes.

export const REUSE_MODES = ['reference', 'extend-in-place', 'extract-common']
const REUSE_FITS = ['exact', 'partial', 'none']
const RISKS = ['low', 'medium', 'high']

function str(value) {
  return String(value ?? '').trim()
}

function normalizePath(path) {
  return str(path).replace(/\\/g, '/').replace(/^\.\//, '').replace(/(?:#|:)\S*$/, '')
}

function validExisting(existing) {
  return Array.isArray(existing) && existing.length > 0 &&
    existing.every(item => item && str(item.path) && str(item.symbol))
}

export function validateDiscoveryReuse(discovery = {}) {
  const errors = []
  const reuse = discovery?.reuse
  if (reuse === undefined) return errors
  if (!Array.isArray(reuse)) {
    errors.push('discovery.json: "reuse" debe ser un array.')
    return errors
  }

  reuse.forEach((entry, index) => {
    const where = `discovery.json reuse[${index}]`
    if (!entry || typeof entry !== 'object') {
      errors.push(`${where}: debe ser un objeto.`)
      return
    }
    if (!str(entry.capability)) errors.push(`${where}: falta "capability".`)
    if (!REUSE_MODES.includes(entry.mode)) {
      if (entry.mode === 'new') {
        errors.push(`${where}: mode=new ya no es reuso; usá discovery.new_code[] (decisión negativa).`)
      } else {
        errors.push(`${where}: "mode" inválido (${entry.mode ?? 'ausente'}).`)
      }
      return
    }
    const fit = entry.fit ?? 'partial'
    if (!REUSE_FITS.includes(fit)) errors.push(`${where}: "fit" inválido (${fit}).`)
    if (entry.duplicate === true && entry.duplicate_intentional !== true) {
      errors.push(`${where}: duplicate=true requiere duplicate_intentional=true y una razón.`)
    }
    if (entry.duplicate === true && !str(entry.reason)) {
      errors.push(`${where}: duplicate=true requiere "reason".`)
    }

    if (entry.mode === 'reference') {
      if (!validExisting(entry.existing)) {
        errors.push(`${where}: mode=reference requiere al menos un "existing" con path y symbol.`)
      }
      if (entry.duplicate === true) {
        errors.push(`${where}: mode=reference no puede ser duplicate=true.`)
      }
      if (entry.modifies_existing === true) {
        errors.push(`${where}: mode=reference no puede modifies_existing=true.`)
      }
      if (str(entry.blocked_by)) {
        errors.push(`${where}: mode=reference no puede tener "blocked_by" (si hay bloqueo, no es reference).`)
      }
    }

    if (entry.mode === 'extend-in-place') {
      if (!validExisting(entry.existing)) {
        errors.push(`${where}: mode=extend-in-place requiere al menos un "existing" con path y symbol.`)
      }
      if (entry.modifies_existing !== true) {
        errors.push(`${where}: mode=extend-in-place requiere modifies_existing=true.`)
      }
      if (entry.duplicate === true) {
        errors.push(`${where}: mode=extend-in-place no puede ser duplicate=true.`)
      }
    }

    if (entry.mode === 'extract-common') {
      if (!validExisting(entry.existing)) {
        errors.push(`${where}: mode=extract-common requiere "existing" con los duplicados.`)
      }
      const refactor = entry.refactor
      if (!refactor || typeof refactor !== 'object') {
        errors.push(`${where}: mode=extract-common requiere "refactor".`)
      } else {
        if (!Array.isArray(refactor.from) || refactor.from.length === 0) {
          errors.push(`${where}: refactor.from debe listar las implementaciones duplicadas.`)
        }
        if (!str(refactor.to)) errors.push(`${where}: refactor.to debe indicar el destino/extracción.`)
        if (!Array.isArray(refactor.call_sites) || refactor.call_sites.length === 0) {
          errors.push(`${where}: refactor.call_sites debe listar los consumidores.`)
        }
        if (!Array.isArray(refactor.tests) || refactor.tests.length === 0) {
          errors.push(`${where}: refactor.tests debe listar los tests que cubren el refactor.`)
        }
        if (refactor.risk !== undefined && !RISKS.includes(refactor.risk)) {
          errors.push(`${where}: refactor.risk inválido.`)
        }
      }
    }

    if (entry.mode === 'new') {
      errors.push(`${where}: mode=new ya no es reuso; usá discovery.new_code[] (decisión negativa).`)
    }
  })

  return errors
}

// Decisión negativa (no es reuso): capability buscada, no encontrada.
export function validateDiscoveryNewCode(discovery = {}) {
  const errors = []
  const entries = discovery?.new_code
  if (entries === undefined) return errors
  if (!Array.isArray(entries)) {
    errors.push('discovery.json: "new_code" debe ser un array.')
    return errors
  }
  entries.forEach((entry, index) => {
    const where = `discovery.json new_code[${index}]`
    if (!entry || typeof entry !== 'object') { errors.push(`${where}: debe ser un objeto.`); return }
    if (!str(entry.capability)) errors.push(`${where}: falta "capability".`)
    if (!str(entry.why_not_reuse)) errors.push(`${where}: falta "why_not_reuse".`)
    const searched = Array.isArray(entry.searched) ? entry.searched.filter(str) : []
    const evidence = Array.isArray(entry.evidence) ? entry.evidence.filter(str) : []
    if (searched.length === 0 && evidence.length === 0) {
      errors.push(`${where}: requiere evidencia de búsqueda ("searched" o "evidence").`)
    }
  })
  return errors
}

// Patrón/decisión: se sigue/adapta/reemplaza; no se busca símbolo.
export function validateDiscoveryPatterns(discovery = {}) {
  const errors = []
  const entries = discovery?.patterns
  if (entries === undefined) return errors
  if (!Array.isArray(entries)) {
    errors.push('discovery.json: "patterns" debe ser un array.')
    return errors
  }
  const MODES = ['follow', 'adapt', 'replace', 'new']
  entries.forEach((entry, index) => {
    const where = `discovery.json patterns[${index}]`
    if (!entry || typeof entry !== 'object') { errors.push(`${where}: debe ser un objeto.`); return }
    if (!str(entry.name)) errors.push(`${where}: falta "name".`)
    if (!str(entry.source)) errors.push(`${where}: falta "source" (DA/ADR/patrón citado).`)
    if (!MODES.includes(entry.mode)) errors.push(`${where}: "mode" inválido (${entry.mode ?? 'ausente'}).`)
    if (entry.mode && entry.mode !== 'new') {
      const applied = Array.isArray(entry.applied_in) ? entry.applied_in.filter(str) : []
      if (applied.length === 0) errors.push(`${where}: mode!=new requiere "applied_in" no vacío.`)
    }
  })
  return errors
}

// Agregado: reuse[] + new_code[] + patterns[].
export function validateReuseAssessment(discovery = {}) {
  return [
    ...validateDiscoveryReuse(discovery),
    ...validateDiscoveryNewCode(discovery),
    ...validateDiscoveryPatterns(discovery),
  ]
}
