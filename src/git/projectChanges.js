// Cambios locales trackeados, sin asumir nombres de archivo. Se usan para
// avisar/encauzar cambios de proyecto/base antes de iniciar un ticket.

export function parseTrackedDirtyFiles(statusOutput = '') {
  const files = []
  for (const rawLine of String(statusOutput ?? '').split(/\r?\n/)) {
    if (!rawLine.trim()) continue
    let path = rawLine.slice(3).trim()
    if (!path) continue
    if (path.includes(' -> ')) path = path.split(' -> ').pop().trim()
    if (path.startsWith('"') && path.endsWith('"')) path = path.slice(1, -1)
    path = path.replace(/\\/g, '/').replace(/^\.\//, '')
    if (path && !files.includes(path)) files.push(path)
  }
  return files
}

export function formatProjectChangesNotice(files = [], { baseBranch = 'main' } = {}) {
  const list = (files ?? []).map(String).filter(Boolean)
  if (list.length === 0) return ''
  const sample = list.slice(0, 10).map(file => `    - ${file}`).join('\n')
  const more = list.length > 10 ? `\n    ... (+${list.length - 10} más)` : ''
  return `  ⚠ ${list.length} archivo(s) con cambios locales trackeados antes de iniciar (no atados a este ticket):\n` +
    `${sample}${more}\n` +
    `    Si son cambios de proyecto/base (cualquier archivo: config, docs, compose, dependencias, código compartido), ` +
    `integralos en ${baseBranch} con:\n` +
    `      harness base commit <archivos...>\n` +
    `    Si son de este ticket, dejalo para declararlos en su contrato/impl; si son de otro trabajo, el stash automático los preserva.`
}
