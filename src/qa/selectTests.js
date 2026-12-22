// Selección de tests por inputs declarados (M23.3). Pura: no ejecuta nada.
// Devuelve { full, selected, skipped, unknown, commands }.

export function normalizeInputPath(file) {
  return String(file ?? '').replace(/\\/g, '/').replace(/^\.\//, '').trim()
}

// Globs con `**`, `*`, `?`, y negación `!`.
export function globToRegex(glob) {
  const g = normalizeInputPath(glob)
  let re = ''
  let i = 0
  while (i < g.length) {
    const c = g[i]
    if (c === '*') {
      if (g[i + 1] === '*') {
        if (g[i + 2] === '/') { re += '(?:.*/)?'; i += 3 } else { re += '.*'; i += 2 }
      } else { re += '[^/]*'; i++ }
    } else if (c === '?') { re += '[^/]'; i++ }
    else { re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&'); i++ }
  }
  return new RegExp(`^${re}$`)
}

export function matchesGlobs(file, globs = []) {
  const positives = globs.filter(g => !String(g).startsWith('!'))
  const negatives = globs.filter(g => String(g).startsWith('!')).map(g => String(g).slice(1))
  const target = normalizeInputPath(file)
  const hit = positives.some(g => globToRegex(g).test(target))
  if (!hit) return false
  return !negatives.some(g => globToRegex(g).test(target))
}

// Extrae los globs de archivo de `test.inputs` y si están declarados.
// - undefined → no declarado (impact unknown)
// - array → lista de globs
// - objeto → .files
export function inputFiles(test = {}) {
  const inputs = test?.inputs
  if (inputs === undefined || inputs === null) return { files: [], declared: false }
  if (Array.isArray(inputs)) {
    const files = inputs.map(normalizeInputPath).filter(Boolean)
    return { files, declared: files.length > 0 }
  }
  const files = Array.isArray(inputs.files) ? inputs.files.map(normalizeInputPath).filter(Boolean) : []
  return { files, declared: files.length > 0 }
}

export function selectTests({
  tests = [],
  changedFiles = null,
  runner = null,
  onlyNames = null,
  full = false,
  coverageTestNames = null,
} = {}) {
  const selected = []
  const skipped = []
  const unknown = []
  const only = Array.isArray(onlyNames) && onlyNames.length > 0 ? new Set(onlyNames) : null
  const changed = changedFiles === null ? null : changedFiles.map(normalizeInputPath).filter(Boolean)

  for (const test of tests) {
    const name = String(test?.name ?? '').trim()
    if (!name) continue

    if (only) {
      if (only.has(name)) selected.push({ name, reason: 'onlyNames' })
      else skipped.push({ name, reason: 'no pedido en --test' })
      continue
    }

    if (full) { selected.push({ name, reason: 'full' }); continue }
    if (test?.global === true) { selected.push({ name, reason: 'global' }); continue }

    // Sin diff: solo globales; se marca full-run.
    if (changed === null) { selected.push({ name, reason: 'sin diff (full)' }); continue }

    const { files, declared } = inputFiles(test)
    if (!declared) {
      selected.push({ name, reason: 'sin inputs declarados' })
      unknown.push({ name, reason: 'sin inputs declarados' })
      continue
    }

    const matches = changed.some(file => matchesGlobs(file, files))
    if (matches) selected.push({ name, reason: 'input match' })
    else skipped.push({ name, reason: 'sin cambios en inputs' })
  }

  // Cobertura es aditiva: agrega tests, nunca omite.
  if (Array.isArray(coverageTestNames)) {
    for (const name of coverageTestNames) {
      if (!selected.some(s => s.name === name)) selected.push({ name, reason: 'coverage' })
    }
  }

  return {
    full: full || changed === null,
    selected,
    skipped,
    unknown,
    commands: [],
  }
}
