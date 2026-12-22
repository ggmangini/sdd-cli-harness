// ─── Mapa de código en docs/architecture.md ───────────────────────────────────
// El mapa (estructura de folders y archivos por módulo) lo define el humano
// vía el flujo correcto (arquitecto + aprobación). El CLI jamás lo inventa:
// solo exige su presencia y valida conformidad contra él.
//
// Formato esperado (sección ##):
//   ## Mapa de código   (acepta: Code map, Estructura del proyecto, Project structure)
//   - módulo X → `src/x/`
//   - migraciones → `db/migrations/`
// Puro y testeado.

export const MAP_HEADING_RE = /^##\s+(mapa de c[oó]digo|code map|estructura del proyecto|project structure|mapa del c[oó]digo)\s*$/im

// Extrae la sección del mapa y los directorios declarados (rutas entre
// backticks que terminan en /, o líneas que son una ruta terminada en /).
export function extractCodeMap(archMd) {
  const text = archMd ?? ''
  const m = text.match(MAP_HEADING_RE)
  if (!m || m.index === undefined) return { found: false, dirs: [], raw: '' }
  const after = text.slice(m.index + m[0].length)
  const next = after.search(/^##\s+/m)
  const raw = (next === -1 ? after : after.slice(0, next)).trim()
  if (!raw) return { found: false, dirs: [], raw: '' }
  const dirs = new Set()
  for (const line of raw.split('\n')) {
    const t = line.trim()
    for (const b of t.match(/`([^`]+)`/g) ?? []) {
      const p = b.slice(1, -1).trim().replace(/\\/g, '/').replace(/^\.\//, '')
      if (p.endsWith('/')) dirs.add(p)
    }
    if (/^[-*]?\s*[A-Za-z0-9_@][A-Za-z0-9_@./-]*\/\s*$/.test(t)) {
      dirs.add(t.replace(/^[-*]\s*/, '').trim())
    }
  }
  return { found: dirs.size > 0, dirs: [...dirs].sort(), raw }
}

// Conformidad (cláusula de abuelo incluida por el llamador: solo se pasan
// archivos NUEVOS): cada archivo debe vivir bajo un dir del mapa o estar
// mencionado en tasks.md. Retorna violaciones con motivo.
export function checkPathConformity({ files, mapDirs, tasksText }) {
  const dirs = (mapDirs ?? []).map(d => d.replace(/\\/g, '/'))
  const tasks = tasksText ?? ''
  const violations = []
  for (const raw of files ?? []) {
    const f = raw.replace(/\\/g, '/').replace(/^\.\//, '')
    if (dirs.some(d => f === d.replace(/\/$/, '') || f.startsWith(d))) continue
    if (tasks.includes(raw) || tasks.includes(f)) continue
    violations.push({ file: raw, reason: 'fuera del Mapa de código y no declarado en tasks.md' })
  }
  return violations
}
