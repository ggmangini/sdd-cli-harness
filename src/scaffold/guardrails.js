// ─── Guardrails anti git-destructivo a nivel plataforma ──────────────────────
// El prompt que dice "no lo hagas" es advisory: un agente puede ignorarlo.
// Esto genera enforcement REAL donde la plataforma lo soporta:
//   - OpenCode (`opencode.json`): `permission.bash` granular con `deny`
//     (el deny se impone incluso en `--auto`). Ver docs/permissions.
//   - Claude Code (`.claude/settings.json` compartido): `permissions.deny`
//     con matchers `Bash(...)` (deny/ask aplican sin workspace trust).
// Regla de merge: SOLO añadir denies, jamás cambiar la postura existente
// (allow/ask) ni borrar claves del usuario. Re-ejecutable (idempotente).

// Comandos que ningún agente debe correr jamás: git es propiedad del CLI.
// Uncommitted changes = trabajo vivo de otros tickets.
export const GIT_DESTRUCTIVE_BASH_PATTERNS = [
  'git reset*',
  'git clean*',
  'git checkout -- *',
  'git checkout -f*',
  'git restore*',
  'git stash drop*',
  'git stash clear*',
  'git push --force*',
  'git push -f*',
  'git push * --force*',
  'git push * -f*',
  // Release: el bump es una decisión del ticket y el agente puede ejecutarlo.
  // El tag sigue siendo del CLI: se crea al cerrar, apuntando al commit del bump.
  'git tag*',
]

// Los tests directos no certifican: el broker (`harness qa-validate`) es el
// único que registra evidencia reutilizable. El patrón sale del comando real
// del proyecto, no de una lista de stacks.
function collapseDuplicateSlashes(value) {
  // No toca el "//" de un protocolo (http://, https://).
  return String(value).replace(/(^|[^:])\/{2,}/g, '$1/')
}

export function rawTestDenyPatterns(command) {
  const text = String(command ?? '').trim()
  if (!text || /^harness\s+qa-validate\b/.test(text)) return []
  if (/[\r\n]/.test(text)) return []
  // Prefijo antes de argumentos variables/placeholder. El placeholder se
  // convierte en wildcard: borrarlo dejaba rutas inválidas como progress//playwright.
  const prefix = collapseDuplicateSlashes(
    text
      .split(/\s+--/)[0]
      .replace(/\$\{[^}]+\}/g, '*')
      .replace(/<[^>]+>/g, '*')
      .replace(/\s+/g, ' ')
      .trim()
  )
  if (!prefix) return []
  return [prefix.endsWith('*') ? prefix : `${prefix}*`]
}

function denyPatterns(extra = []) {
  return [...new Set([...GIT_DESTRUCTIVE_BASH_PATTERNS, ...(extra ?? [])])]
}

// OpenCode: objeto granular para `permission.bash`. `baseLevel` = postura
// previa explícita ("ask"/"allow"); null = sin postura previa (se hereda el
// default de la plataforma, no se inventa). Las denies van AL FINAL porque
// la última regla coincidente gana (docs/permissions).
export function opencodeBashPermission(baseLevel = null, extraDenies = []) {
  if (baseLevel === 'deny') return 'deny'
  const out = {}
  if (baseLevel) out['*'] = baseLevel
  for (const p of denyPatterns(extraDenies)) out[p] = 'deny'
  return out
}

// Claude Code: entradas `permissions.deny`.
export function claudeDenyRules(extraDenies = []) {
  return denyPatterns(extraDenies).map((p) => `Bash(${p})`)
}

// Merge puro de un opencode.json ya parseado (o null si no existe).
// Retorna { config, changed }.
export function mergeOpencodeConfig(existing, extraDenies = []) {
  const base = existing && typeof existing === 'object' && !Array.isArray(existing)
    ? JSON.parse(JSON.stringify(existing))
    : {}
  let changed = false
  if (!base.$schema) {
    base.$schema = 'https://opencode.ai/config.json'
    changed = true
  }
  const perm = base.permission
  if (typeof perm === 'string') {
    // "allow"/"ask" global → objeto equivalente con la postura explícita en
    // cada nivel (misma semántica, permite añadir denies granulares).
    base.permission = perm === 'deny' ? 'deny' : { '*': perm, bash: { '*': perm } }
    changed = true
  } else if (!perm || typeof perm !== 'object' || Array.isArray(perm)) {
    base.permission = {}
    changed = true
  }
  if (base.permission === 'deny') return { config: base, changed }
  const cur = base.permission.bash
  let baseLevel = null
  if (typeof cur === 'string') baseLevel = cur
  else if (cur && typeof cur === 'object' && !Array.isArray(cur)) {
    if (typeof cur['*'] === 'string') baseLevel = cur['*']
  } else if (cur !== undefined) {
    baseLevel = null // forma inesperada: se reemplaza por denies puros
    changed = true
  }
  const curKeys = cur && typeof cur === 'object' && !Array.isArray(cur) ? cur : {}
  // Conservar reglas del usuario (orden), imponer denies al final.
  const merged = {}
  let sawCatchAll = false
  for (const [k, v] of Object.entries(curKeys)) {
    if (denyPatterns(extraDenies).includes(k)) continue // la re-ponemos al final
    merged[k] = v
    if (k === '*') sawCatchAll = true
  }
  // Postura previa explícita sin catch-all propio: fijarla primero (las
  // denies van después para ganar por last-match-wins).
  if (baseLevel && !sawCatchAll) merged['*'] = baseLevel
  for (const p of denyPatterns(extraDenies)) merged[p] = 'deny'
  if (JSON.stringify(merged) !== JSON.stringify(curKeys)) changed = true
  // Si había catch-all propio del usuario, mantenerlo primero (ya está).
  base.permission.bash = merged
  return { config: base, changed }
}

// Merge puro de un .claude/settings.json ya parseado (o null).
// Retorna { config, changed }. Las listas `deny` se unen (la plataforma las
// combina entre scopes, así que añadir es seguro).
export function mergeClaudeSettings(existing, extraDenies = []) {
  const base = existing && typeof existing === 'object' && !Array.isArray(existing)
    ? JSON.parse(JSON.stringify(existing))
    : {}
  let changed = false
  if (!base.permissions || typeof base.permissions !== 'object' || Array.isArray(base.permissions)) {
    base.permissions = {}
    changed = true
  }
  const deny = Array.isArray(base.permissions.deny) ? [...base.permissions.deny] : []
  if (!Array.isArray(base.permissions.deny)) changed = true
  for (const r of claudeDenyRules(extraDenies)) {
    if (!deny.includes(r)) {
      deny.push(r)
      changed = true
    }
  }
  base.permissions.deny = deny
  return { config: base, changed }
}

// Líneas YAML para el frontmatter `permission:` de los wrappers
// `.opencode/agents/*.md`. `level` = postura actual del rol ("ask"/"deny").
// Con "ask" se expande a objeto granular (las denies ganan por ir últimas);
// con "deny" se deja el string (ya lo bloquea todo).
export function bashFrontmatterLines(level, extraDenies = []) {
  if (level !== 'ask' && level !== 'allow') return [`  bash: ${level}`]
  const lines = ['  bash:', `    "*": ${level}`]
  for (const p of denyPatterns(extraDenies)) lines.push(`    ${JSON.stringify(p)}: deny`)
  return lines
}

// ─── Aplicación a disco (impura) ─────────────────────────────────────────────
// Lee, fusiona y escribe `opencode.json` + `.claude/settings.json` del
// proyecto. Nunca destruye config del usuario: JSON inválido → backup +
// aviso + skip (fail-loud, sin pérdida). Retorna resumen por archivo.
export async function ensureProjectGuardrails(cwd = process.cwd(), { rawTestCommands = null } = {}) {
  const fsExtra = (await import('fs-extra')).default
  const { join } = await import('path')
  const chalk = (await import('chalk')).default
  const out = {}
  let commands = rawTestCommands
  if (commands === null) {
    try {
      const config = JSON.parse(await fsExtra.readFile(join(cwd, 'harness.config.json'), 'utf8'))
      const { qaRunner } = await import('../qa/testCommand.js')
      const resolved = qaRunner(config).command
      commands = resolved ? [resolved] : []
    } catch {
      commands = []
    }
  }
  const extraDenies = [...new Set((commands ?? []).flatMap(rawTestDenyPatterns))]
  if (extraDenies.length > 0) {
    console.log(chalk.gray(`  ${extraDenies.length} test command(s) directos redirigidos a harness qa-validate`))
  }

  async function ensureOne(relPath, mergeFn, label) {
    const abs = join(cwd, relPath)
    let existing = null
    let hadFile = false
    if (await fsExtra.pathExists(abs)) {
      hadFile = true
      try {
        existing = JSON.parse(await fsExtra.readFile(abs, 'utf8'))
      } catch {
        const bak = `${abs}.harness-invalid-${Date.now()}.bak`
        await fsExtra.writeFile(bak, await fsExtra.readFile(abs, 'utf8')).catch(() => {})
        console.log(chalk.yellow(`  ⚠ ${label}: JSON inválido — no se toca (backup en ${bak}). Añade las reglas deny a mano.`))
        return { file: relPath, status: 'skipped-invalid' }
      }
    }
    const { config, changed } = mergeFn(existing)
    if (!changed && hadFile) return { file: relPath, status: 'ok' }
    await fsExtra.ensureDir(join(abs, '..'))
    await fsExtra.writeFile(abs, JSON.stringify(config, null, 2) + '\n', 'utf8')
    console.log(chalk.gray(`  ✓ ${label}: reglas deny anti git-destructivo ${hadFile ? 'fusionadas' : 'creadas'}`))
    return { file: relPath, status: hadFile ? 'merged' : 'created' }
  }

  out.opencode = await ensureOne('opencode.json', mergeOpencodeConfig, 'opencode.json')
  out.claude = await ensureOne(join('.claude', 'settings.json'), mergeClaudeSettings, '.claude/settings.json')
  return out
}
