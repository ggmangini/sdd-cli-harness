// Marcadores explícitos, no cualquier <...> (los comparadores JS usan `<`).
export const PLACEHOLDER_RE = /\b(?:TBD|TODO)\b|<\s*(?:placeholder|todo|tbd|your[-_ ]?[^>]*|ruta|path|cmd|command|archivo|file|valor|value|\.{3})\s*>|^\s*\.\.\.\s*$|\|\|\s*true\b/i

// No-op solo si TODO el check es trivial; un `process.exit(0)` dentro de una
// rama con trabajo previo es legítimo.
export const NOOP_CHECK_RE = /^\s*(?:true|false|:|exit\s+0|echo\s+ok|echo\s+true|process\.exit\(0\);?|node\s+-e\s+["']?process\.exit\(0\);?["']?)\s*$/i

// Un check que DETECTA placeholders (new RegExp('TODO|TBD'), /TODO/) es
// válido: los tokens viven dentro de un literal, no son el placeholder del
// check. Se enmascaran strings y regex antes de buscar marcadores.
export function maskCodeLiterals(command) {
  let text = String(command ?? '')
  // Strings simples, dobles y backticks, con escapes.
  text = text.replace(/'(?:\\.|[^'\\])*'/g, "''")
  text = text.replace(/"(?:\\.|[^"\\])*"/g, '""')
  text = text.replace(/`(?:\\.|[^`\\])*`/g, '``')
  // Regex literales /.../flags. Conservador: no toca // comentarios de URL.
  text = text.replace(/\/(?![/*])(?:\\.|[^/\\\n])+\/[gimsuy]*/g, '/regex/')
  return text
}

export function isPlaceholderCheck(check) {
  const text = String(check ?? '')
  if (NOOP_CHECK_RE.test(text)) return true
  return PLACEHOLDER_RE.test(maskCodeLiterals(text))
}
