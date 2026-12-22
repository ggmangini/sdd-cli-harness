import { NodeSSH } from 'node-ssh'
import { Octokit } from '@octokit/rest'
import { statSync } from 'fs'
import { readFile } from 'fs/promises'
import { homedir } from 'os'
import { join } from 'path'
import chalk from 'chalk'

// Flag global de verbosidad SSH (lo activa deploy/rollback con --verbose).
export const sshDebug = { verbose: false }

export function shQuote(s) {
  return `'` + String(s).replace(/'/g, `'\\''`) + `'`
}

export function resolveSshKey(target, mcp) {
  return mcp.deploy?.ssh_key ?? target.ssh_key ?? mcp.github?.ssh_key_path
    ?? join(homedir(), '.ssh', 'id_rsa')
}

// Valida que la llave exista y sea un archivo (no un directorio).
// Sin esto, node-ssh revienta con `EISDIR: illegal operation on a directory, read`
// sin decir qué ruta es la culpable.
export function assertSshKeyFile(keyPath, targetName) {
  let st = null
  try {
    st = statSync(keyPath)
  } catch {
    throw new Error(`Target "${targetName}": ssh_key no existe: ${keyPath}`)
  }
  if (!st.isFile()) {
    throw new Error(
      `Target "${targetName}": ssh_key es un directorio, debe apuntar al archivo ` +
      `de la llave privada (ej: ${join(homedir(), '.ssh', 'id_ed25519')}): ${keyPath}`
    )
  }
  return keyPath
}

export function assertSafeRef(ref, label = 'ref') {
  if (!/^[A-Za-z0-9._\/-]+$/.test(ref)) throw new Error(`${label} inválido: "${ref}"`)
  return ref
}

export async function connect(target, mcp) {
  for (const f of ['host', 'user', 'path']) {
    if (!target[f]) throw new Error(`Target "${target.name}" sin campo requerido: ${f}`)
  }
  const explicitKey = mcp.deploy?.ssh_key ?? target.ssh_key ?? mcp.github?.ssh_key_path
  const ssh = new NodeSSH()
  const conn = {
    host:           target.host,
    port:           target.port ?? 22,
    username:       target.user,
    readyTimeout:   15000,
  }
  // Solo llave si hay una explícita o password no es el único método;
  // si solo hay password, omitir privateKeyPath para no fallar con ENOENT
  if (explicitKey) {
    conn.privateKeyPath = assertSshKeyFile(explicitKey, target.name)
  } else if (!target.password) {
    // process.env.HOME no existe en Windows → os.homedir() multiplataforma
    conn.privateKeyPath = join(homedir(), '.ssh', 'id_rsa')
  }
  if (mcp.deploy?.passphrase ?? target.passphrase) conn.passphrase = mcp.deploy?.passphrase ?? target.passphrase
  const pwd = target.password ?? mcp.deploy?.password
  if (pwd) conn.password = pwd
  if (target.password || target.passphrase) {
    console.log(chalk.yellow(`  [${target.name}] aviso: password/passphrase en harness.config.json queda commiteado — prefiere mcp.config.json deploy.*`))
  }
  if (sshDebug.verbose) conn.debug = (msg) => console.log(chalk.gray(`  [ssh] ${String(msg).trim()}`))
  try {
    await ssh.connect(conn)
  } catch (err) {
    if (sshDebug.verbose && err?.stack) console.log(chalk.red(`  [ssh] ${err.stack}`))
    throw hintSshError(err)
  }
  return ssh
}

// Auto-instala la llave pública en el servidor tras conectar (ssh-copy-id).
// Si el CLI entró con password, deja la .pub autorizada para que los
// siguientes deploys entren solo con llave. Best-effort: no aborta el deploy.
export async function ensureRemoteAuthorizedKey(ssh, targetName, keyPath) {
  if (!keyPath) return false
  let pub = null
  try {
    pub = (await readFile(`${keyPath}.pub`, 'utf8')).trim()
  } catch {
    return false
  }
  if (!/^(ssh-ed25519|ecdsa-|sk-ssh-|ssh-rsa) /.test(pub)) return false
  const check = await execCmd(ssh, `grep -qxF ${shQuote(pub)} ~/.ssh/authorized_keys 2>/dev/null && echo yes || echo no`)
  if (check.stdout.trim() === 'yes') return true
  const inst = await execCmd(ssh, `mkdir -p ~/.ssh && chmod 700 ~/.ssh && grep -qxF ${shQuote(pub)} ~/.ssh/authorized_keys 2>/dev/null || echo ${shQuote(pub)} >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys && echo ok`)
  const ok = inst.stdout.trim().endsWith('ok')
  if (ok) console.log(chalk.green(`  [${targetName}] llave pública autorizada en el servidor (próximos deploys con llave)`))
  return ok
}

// Convierte errores crudos de node-ssh en mensajes accionables.
export function hintSshError(err) {
  const msg = err?.message ?? String(err)
  if (/no passphrase/i.test(msg)) {
    return new Error(`${msg} — la llave está cifrada: agrega su passphrase en mcp.config.json → deploy.passphrase`)
  }
  if (/cannot parse privatekey|invalid private key/i.test(msg)) {
    return new Error(`${msg} — revisa que ssh_key apunte al archivo de la llave PRIVADA (sin .pub)`)
  }
  if (/all configured authentication methods failed/i.test(msg)) {
    return new Error(
      `${msg} — el servidor rechazó la llave: configura password ` +
      `(mcp.config.json → deploy.password) y el CLI autoriza tu .pub solo en el primer deploy`
    )
  }
  return err
}

export async function execCmd(ssh, cmd, opts = {}, timeoutMs = 300000) {
  let timer
  try {
    return await Promise.race([
      ssh.execCommand(cmd, opts),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`SSH timeout ${timeoutMs}ms: ${cmd.slice(0, 80)}`)), timeoutMs) }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export function resolveRepo(target, harness) {
  const repoUrl = target.repo ?? (harness.project.github_repo ? `https://github.com/${harness.project.github_repo}.git` : null)
  if (!repoUrl) throw new Error('Sin repo: configura target.repo o project.github_repo')
  return repoUrl
}

// Mensaje accionable cuando git en el VPS no puede autenticar contra GitHub.
// Se usa en clone/fetch/pull: el SSH al VPS funciona, pero el VPS → GitHub no.
export function repoAuthHint(target, harness) {
  const parsed = parseGitHubRepo(target, harness)
  const repo = parsed ? `${parsed.owner}/${parsed.repo}` : (target.repo ?? harness.project?.github_repo ?? 'owner/repo')
  return `repo privado sin acceso desde el VPS (${repo}): configura github.token en mcp.config.json (scopes repo + Administration:read-write para deploy keys) o pon target.repo en SSH (git@github.com:...) con deploy key manual`
}

// Error de git que indica repo privado o URL inexistente (GitHub pide
// credenciales en vez de 404 y el deploy no es interactivo).
export function isRepoAuthError(msg) {
  return /could not read Username|Authentication failed|Invalid username or password|Repository not found|Permission denied \(publickey\)/i.test(msg ?? '')
}

// owner/repo desde target.repo (SSH o HTTPS) o project.github_repo.
export function parseGitHubRepo(target, harness) {
  const raw = target.repo ?? harness.project.github_repo ?? null
  if (!raw) return null
  let m = raw.match(/git@github\.com:([^/]+)\/(.+?)(?:\.git)?$/)
    ?? raw.match(/https?:\/\/github\.com\/([^/]+)\/(.+?)(?:\.git)?$/)
    ?? raw.match(/^([^/]+)\/(.+?)(?:\.git)?$/)
  if (!m) return null
  const owner = m[1], repo = m[2]
  return { owner, repo, sshUrl: `git@github.com:${owner}/${repo}.git` }
}

// URL HTTPS con token para clonar sin deploy key (fallback cuando el token
// no tiene permiso Administration). Solo requiere scope repo/contents:read.
// No loguear: el token queda en el remote del VPS, no en consola.
function tokenHttpsUrl(owner, repo, token) {
  return `https://x-access-token:${token}@github.com/${owner}/${repo}.git`
}

export function sanitizeToken(msg, token) {
  let s = String(msg ?? '')
  if (token) s = s.split(token).join('***')
  // Tokens embebidos en URLs remotas (pueden no ser el del config: cada deploy
  // pudo dejar uno distinto) y cualquier PAT con formato GitHub.
  return s
    .replace(/(x-access-token:)[^@\s]+(@)/g, '$1***$2')
    .replace(/github_pat_[A-Za-z0-9_]+/g, 'github_pat_***')
    .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}/g, 'gh*_***')
}

// Acceso automático VPS → repo privado: genera keypair en el VPS, la registra
// como deploy key read-only vía API, siembra github.com en known_hosts y deja
// ~/.ssh/config listo. Retorna la URL SSH (o HTTPS con token como fallback
// si el token no tiene permiso Administration). Si el repo es público retorna
// null (nada que hacer). Lanza con mensaje accionable si falta token o repo.
// Traduce el fallo de la API de GitHub a la causa raíz. Antes todo se
// reportaba como "no existe o el token no tiene acceso (scope repo)", que
// mandaba a revisar permisos cuando el problema real solía ser un PAT vencido.
export function githubAccessError(err, { owner, repo }) {
  const code = err?.status ?? err?.response?.status
  const full = `${owner}/${repo}`
  if (code === 401) {
    return `token de GitHub inválido o expirado (401 Bad credentials) → regenera github.token en mcp.config.json`
  }
  if (code === 403) {
    const remaining = err?.response?.headers?.['x-ratelimit-remaining']
    if (remaining === '0') return `GitHub rate limit agotado (403) → espera o usa otro token`
    return `token sin permisos sobre ${full} (403) → fine-grained PAT con Contents: Read (y Administration RW para deploy keys)`
  }
  if (code === 404) {
    return `${full} no existe o el token no lo ve (404) → revisa el nombre del repo y que el PAT lo incluya`
  }
  return `no se pudo consultar ${full}: ${err?.message ?? err}`
}

// Diagnóstico local del token/repo (no toca el VPS, no crea deploy keys).
// Lo usa el preflight del dry-run y el propio deploy antes de conectar.
export async function checkGitHubRepoAccess(mcp, harness, target = {}) {
  const parsed = parseGitHubRepo(target, harness)
  if (!parsed) {
    return { status: 'fail', label: 'github', detail: 'sin owner/repo: configura target.repo o project.github_repo' }
  }
  const token = mcp.github?.token
  if (!token) {
    return { status: 'warn', label: 'github', detail: `sin github.token: solo sirve si ${parsed.owner}/${parsed.repo} es público` }
  }
  const octokit = new Octokit({ auth: token })
  try {
    const info = (await octokit.repos.get({ owner: parsed.owner, repo: parsed.repo })).data
    return {
      status: 'ok',
      label: 'github',
      detail: `${parsed.owner}/${parsed.repo} accesible (${info.private ? 'privado' : 'público'}), default=${info.default_branch}`,
    }
  } catch (err) {
    return { status: 'fail', label: 'github', detail: githubAccessError(err, parsed) }
  }
}

export async function ensureVpsRepoAccess(ssh, target, mcp, harness) {
  const parsed = parseGitHubRepo(target, harness)
  if (!parsed) throw new Error('No se pudo determinar owner/repo: revisa target.repo o project.github_repo')
  const token = mcp.github?.token
  if (!token) throw new Error('Repo privado sin acceso: configura github.token en mcp.config.json')
  const { owner, repo, sshUrl } = parsed
  const octokit = new Octokit({ auth: token })
  let info = null
  try {
    info = (await octokit.repos.get({ owner, repo })).data
  } catch (err) {
    throw new Error(`GitHub: ${githubAccessError(err, parsed)}`)
  }
  if (!info.private) return null
  console.log(chalk.gray(`  [${target.name}] repo privado: configurando acceso del VPS...`))
  await execCmd(ssh, `mkdir -p ~/.ssh && chmod 700 ~/.ssh && touch ~/.ssh/known_hosts ~/.ssh/config && chmod 600 ~/.ssh/known_hosts ~/.ssh/config`)
  const keyName = 'harness_deploy'
  const keyPath = `~/.ssh/${keyName}`
  const pub = await execCmd(ssh, `[ -f ${keyPath} ] && echo yes || echo no`)
  if (pub.stdout.trim() !== 'yes') {
    const gen = await execCmd(ssh, `ssh-keygen -t ed25519 -f ${keyPath} -N "" -C "harness-deploy-${target.name}"`)
    if (gen.code !== 0) throw new Error(`ssh-keygen en el VPS falló: ${gen.stderr || gen.stdout}`)
  }
  const cat = await execCmd(ssh, `cat ${keyPath}.pub`)
  const pubKey = (cat.stdout ?? '').trim()
  if (!/^ssh-ed25519 /.test(pubKey)) throw new Error('No se pudo leer la llave pública del VPS')
  const title = `harness-deploy-${target.name}`
  let keys = []
  try {
    keys = (await octokit.repos.listDeployKeys({ owner, repo })).data
  } catch {
    // Sin permiso Administration no se puede gestionar deploy keys, pero con
    // scope repo/contents sí se puede clonar por HTTPS con token. Fallback
    // en vez de abortar: el deploy sigue y no pide nada manual.
    console.log(chalk.yellow(`  [${target.name}] token sin permiso Administration: usando HTTPS con token (sin deploy key)`))
    const fallback = tokenHttpsUrl(owner, repo, token)
    await execCmd(ssh, `[ -d ${shQuote(`${target.path}/.git`)} ] && git remote set-url origin ${shQuote(fallback)} || true`, { cwd: target.path })
    return fallback
  }
  if (!keys.some((k) => k.title === title)) {
    try {
      await octokit.repos.createDeployKey({ owner, repo, title, key: pubKey, read_only: true })
    } catch {
      console.log(chalk.yellow(`  [${target.name}] token sin permiso para crear deploy keys: usando HTTPS con token (sin deploy key)`))
      const fallback = tokenHttpsUrl(owner, repo, token)
      await execCmd(ssh, `[ -d ${shQuote(`${target.path}/.git`)} ] && git remote set-url origin ${shQuote(fallback)} || true`, { cwd: target.path })
      return fallback
    }
    console.log(chalk.green(`  [${target.name}] deploy key registrada en ${owner}/${repo}`))
  }
  await execCmd(ssh, `ssh-keygen -F github.com >/dev/null 2>&1 || ssh-keyscan -t ed25519 github.com >> ~/.ssh/known_hosts`)
  const cfg = await execCmd(ssh, `grep -q "harness-deploy ${target.name}" ~/.ssh/config 2>/dev/null && echo yes || echo no`)
  if (cfg.stdout.trim() !== 'yes') {
    const block = `# harness-deploy ${target.name}\nHost github.com\n  IdentityFile ${keyPath}\n`
    const w = await execCmd(ssh, `printf '%s' ${shQuote(block)} >> ~/.ssh/config && chmod 600 ~/.ssh/config && echo ok`)
    if (!w.stdout.trim().endsWith('ok')) throw new Error('No se pudo escribir ~/.ssh/config en el VPS')
  }
  // El remoto existente (HTTPS) debe apuntar a la URL SSH para fetch/pull.
  // Best-effort en primer deploy (path aún sin .git): el clone ya usa sshUrl.
  await execCmd(ssh, `[ -d ${shQuote(`${target.path}/.git`)} ] && git remote set-url origin ${shQuote(sshUrl)} || true`, { cwd: target.path })
  return sshUrl
}

// Defaults de lo que NUNCA va a prod (vive en repo, no en deployment).
// El usuario puede ampliar vía target.deploy_excludes; poner `false`... no:
// para incluir algo de la lista, no hay flag — la lista es el mínimo blindado.
export const DEFAULT_PROD_EXCLUDES = [
  'progress',
  'specs',
  'docs',
  '.harness',
  '.opencode',
  '.claude',
  'tests',
  'CHECKPOINTS.md',
  'feature_list.json',
  'harness.config.json',
]

export async function applyProdExcludes(ssh, target) {
  const extra = target.deploy_excludes ?? []
  const all = [...new Set([...DEFAULT_PROD_EXCLUDES, ...extra])]
  if (!all.length) return
  // Validación anti-escape: solo relativos sin .. ni absolutos
  for (const e of all) {
    if (!e || e.startsWith('/') || e.includes('..') || e.includes('\n')) {
      throw new Error(`deploy_excludes inválido: "${e}"`)
    }
  }
  const paths = all.map(e => shQuote(`${target.path}/${e}`)).join(' ')
  const r = await execCmd(ssh, `rm -rf -- ${paths}`, { cwd: target.path })
  if (r.code !== 0) throw new Error(`limpieza prod falló: ${r.stderr}`)
}

async function detectCompose(ssh, target) {
  if (target.compose_file) return target.compose_file
  for (const c of ['docker-compose.yml', 'docker-compose.yaml', 'compose.yaml', 'compose.yml']) {
    const r = await execCmd(ssh, `[ -f ${shQuote(`${target.path}/${c}`)} ] && echo yes || echo no`)
    if (r.stdout.trim() === 'yes') return c
  }
  return 'docker-compose.yml'
}

async function composeUp(ssh, target, composeFile) {
  const cmd = target.compose_cmd ?? 'docker compose'
  // Intento v2, fallback v1 legacy
  let up = await execCmd(ssh, `${cmd} -f ${shQuote(composeFile)} up -d --build`, { cwd: target.path })
  if (up.code !== 0 && /not found|unknown|no such/i.test(up.stderr + up.stdout) && !target.compose_cmd) {
    up = await execCmd(ssh, `docker-compose -f ${shQuote(composeFile)} up -d --build`, { cwd: target.path })
  }
  if (up.code !== 0) throw new Error(`docker compose up falló: ${up.stderr || up.stdout}`)
}

export async function healthCheck(healthUrl, headers = {}) {
  if (!healthUrl) return
  let lastErr = null
  for (let i = 1; i <= 3; i++) {
    try {
      const ctrl = new AbortController()
      const t = setTimeout(() => ctrl.abort(), 10000)
      const res = await fetch(healthUrl, { headers, signal: ctrl.signal })
      clearTimeout(t)
      if (res.ok) return
      lastErr = new Error(`Health check ${res.status} (intento ${i}/3)`)
    } catch (err) {
      lastErr = err
    }
    await new Promise(r => setTimeout(r, 2000 * i))
  }
  throw new Error(`Health check falló: ${lastErr?.message}`)
}

export async function deploy(target, env, cwd, mcp, harness) {
  const branch = assertSafeRef(target.branch ?? 'main', 'branch')
  const ssh = await connect(target, mcp)
  try {
    // ssh-copy-id automático: si entramos con password, deja la .pub autorizada
    try {
      await ensureRemoteAuthorizedKey(ssh, target.name, resolveSshKey(target, mcp))
    } catch (err) {
      console.log(chalk.yellow(`  [${target.name}] no se pudo auto-instalar la llave: ${err.message}`))
    }
    const check = await execCmd(ssh, `[ -d ${shQuote(`${target.path}/.git`)} ] && echo "exists" || echo "missing"`)
    // Repo privado: el SSH al VPS funciona pero el VPS → GitHub no.
    // Si hay token, registra la deploy key (o fallback HTTPS con token) y
    // repara el remote tanto en primer clone como en fetch/pull existentes.
    let repoUrl = resolveRepo(target, harness)
    if (mcp.github?.token) {
      try {
        const accessUrl = await ensureVpsRepoAccess(ssh, target, mcp, harness)
        if (accessUrl) repoUrl = accessUrl
      } catch (err) {
        // Repo inexistente o token sin scope repo: no tiene sentido intentar
        // el clone, se aborta con el mensaje accionable de la causa raíz.
        throw err
      }
    }
    const ghToken = mcp.github?.token
    if (check.stdout.trim() === 'missing') {
      // path puede existir no-vacío sin .git (creado por panel) → init+fetch en vez de clone
      const ls = await execCmd(ssh, `ls -A ${shQuote(target.path)} 2>/dev/null | head -1`)
      if (ls.stdout.trim()) {
        const init = await execCmd(ssh, `git init && git remote add origin ${shQuote(repoUrl)} || git remote set-url origin ${shQuote(repoUrl)}`, { cwd: target.path })
        if (init.code !== 0) throw new Error(`git init/remote falló: ${init.stderr}`)
        const fetch0 = await execCmd(ssh, `git fetch origin ${shQuote(branch)} --depth 1`, { cwd: target.path })
        if (fetch0.code !== 0) {
          const raw = sanitizeToken(fetch0.stderr || fetch0.stdout, ghToken)
          if (isRepoAuthError(raw)) throw new Error(`git fetch falló (auth): ${raw} — ${repoAuthHint(target, harness)}`)
          throw new Error(`git fetch falló: ${raw}`)
        }
        const co0 = await execCmd(ssh, `git checkout -B ${shQuote(branch)} origin/${shQuote(branch)}`, { cwd: target.path })
        if (co0.code !== 0) throw new Error(`git checkout ${branch} falló: ${co0.stderr}`)
      } else {
        const clone = await execCmd(ssh, `git clone --recurse-submodules -b ${shQuote(branch)} ${shQuote(repoUrl)} ${shQuote(target.path)}`)
        if (clone.code !== 0) {
          const raw = sanitizeToken(clone.stderr || clone.stdout, ghToken)
          if (isRepoAuthError(raw)) throw new Error(`git clone falló (auth): ${raw} — ${repoAuthHint(target, harness)}`)
          throw new Error(`git clone falló: ${sanitizeToken(raw, ghToken)}`)
        }
      }
    } else {
      // Vuelve a la rama (repara detached HEAD de un rollback previo) y actualiza ff-only
      const fetch = await execCmd(ssh, 'git fetch --prune origin', { cwd: target.path })
      if (fetch.code !== 0) {
        const raw = sanitizeToken(fetch.stderr || fetch.stdout, ghToken)
        if (isRepoAuthError(raw)) throw new Error(`git fetch falló (auth): ${raw} — ${repoAuthHint(target, harness)}`)
        throw new Error(`git fetch falló: ${raw}`)
      }
      const co = await execCmd(ssh, `git checkout ${shQuote(branch)}`, { cwd: target.path })
      if (co.code !== 0) throw new Error(`git checkout ${branch} falló: ${co.stderr}`)
      const pull = await execCmd(ssh, `git pull --ff-only origin ${shQuote(branch)}`, { cwd: target.path })
      if (pull.code !== 0) throw new Error(`git pull falló (¿cambios locales o historia divergente en servidor?): ${pull.stderr}`)
      const sub = await execCmd(ssh, 'git submodule update --init --recursive', { cwd: target.path })
      if (sub.code !== 0) throw new Error(`submodule update falló: ${sub.stderr}`)
    }

    const compose = await detectCompose(ssh, target)
    await applyProdExcludes(ssh, target)
    await composeUp(ssh, target, compose)
    await healthCheck(target.health_url, target.health_headers ?? {})
    console.log(chalk.gray(`  [root] docker compose up completado`))
  } finally {
    ssh.dispose()
  }
}

export async function rollback(target, tag, cwd, mcp, harness) {
  assertSafeRef(tag, 'tag')
  const branch = assertSafeRef(target.branch ?? 'main', 'branch')
  const ssh = await connect(target, mcp)
  try {
    // Sin chequear códigos, un tag inexistente reportaba éxito falso
    const fetch = await execCmd(ssh, 'git fetch --tags origin', { cwd: target.path })
    if (fetch.code !== 0) throw new Error(`git fetch --tags falló: ${fetch.stderr}`)
    const co = await execCmd(ssh, `git checkout ${shQuote(tag)}`, { cwd: target.path })
    if (co.code !== 0) throw new Error(`git checkout ${tag} falló: ${co.stderr}`)
    const compose = await detectCompose(ssh, target)
    await applyProdExcludes(ssh, target)
    await composeUp(ssh, target, compose)
    await healthCheck(target.health_url, target.health_headers ?? {})
    console.log(chalk.gray(`  [root] rollback a ${tag} completado (HEAD detached; próximo deploy vuelve a ${branch})`))
  } finally {
    ssh.dispose()
  }
}

// ─── Preflight (dry-run real, solo lectura) ─────────────────────────────────
// Valida lo mismo que rompe el deploy real: SSH, ruta/repo en el VPS, acceso
// del VPS a GitHub, docker/compose, espacio y health actual. NO crea deploy
// keys, NO cambia remotes, NO hace fetch/pull/checkout.
export async function preflight(target, env, cwd, mcp, harness, opts = {}) {
  const checks = []
  const add = (status, label, detail = '') => checks.push({ status, label, detail })
  const token = mcp.github?.token

  try {
    assertSafeRef(target.branch ?? 'main', 'branch')
    add('ok', 'branch', target.branch ?? 'main')
  } catch (err) {
    add('fail', 'branch', err.message)
  }

  if (target.health_url && opts.offline) add('skip', 'health', 'omitido (--offline)')
  if (opts.offline) {
    add('skip', 'ssh', 'omitido (--offline)')
    return checks
  }

  let ssh = null
  try {
    ssh = await connect(target, mcp)
    add('ok', 'ssh', `${target.user}@${target.host}:${target.port ?? 22} autenticado`)
  } catch (err) {
    add('fail', 'ssh', err.message)
    return checks
  }

  try {
    const dirRes = await execCmd(ssh, `[ -d ${shQuote(target.path)} ] && echo dir || echo missing`, {}, 15000)
    const hasDir = dirRes.stdout.trim() === 'dir'
    add(hasDir ? 'ok' : 'warn', 'path', hasDir ? target.path : `${target.path} no existe todavía (el deploy haría git clone)`)

    if (hasDir) {
      const gitRes = await execCmd(ssh, `[ -d ${shQuote(`${target.path}/.git`)} ] && echo yes || echo no`, {}, 15000)
      const isGit = gitRes.stdout.trim() === 'yes'
      add(isGit ? 'ok' : 'warn', 'git', isGit ? 'repo git presente' : 'sin .git (el deploy haría init + fetch)')

      if (isGit) {
        const branch = target.branch ?? 'main'
        const head = await execCmd(ssh, 'git rev-parse --abbrev-ref HEAD', { cwd: target.path }, 15000)
        add('ok', 'rama actual', head.stdout.trim() || '(detached HEAD)')
        // Remote actual: si embebe un token (x-access-token) y el deploy va a
        // reescribirlo con github.token, un ls-remote fallido es reparable, no
        // un bloqueo. Sin token embebido, el fallo sí aborta el deploy.
        const remote = await execCmd(ssh, 'git remote get-url origin', { cwd: target.path }, 15000)
        const rawUrl = (remote.stdout ?? '').trim()
        const url = sanitizeToken(rawUrl, token)
        const hasEmbeddedToken = /x-access-token:[^@]+@github\.com/.test(rawUrl)
        if (url) add(hasEmbeddedToken ? 'warn' : 'ok', 'origin', url)

        // Read-only: prueba real de VPS → GitHub con el remote que ya existe.
        const ls = await execCmd(ssh, `git ls-remote --heads origin ${shQuote(branch)}`, { cwd: target.path }, 30000)
        const out = (ls.stdout ?? '').trim()
        if (ls.code === 0 && out) {
          add('ok', 'vps → github', `${out.split(/\s+/)[0].slice(0, 12)} refs/heads/${branch}`)
        } else if (ls.code === 0) {
          add('fail', 'vps → github', `origin no expone la rama "${branch}"`)
        } else {
          const raw = sanitizeToken(ls.stderr || ls.stdout || 'sin detalle', token).split('\n')[0]
          add(hasEmbeddedToken ? 'warn' : 'fail', 'vps → github',
            `${raw} → ${hasEmbeddedToken ? 'remote con token embebido; el deploy lo reescribe con github.token' : 'el deploy intentaría registrar deploy key con github.token'}`)
        }
      }

      const compose = await detectCompose(ssh, target).catch(() => null)
      add(compose ? 'ok' : 'warn', 'compose', compose ? `${compose} en ${target.path}` : 'sin compose file (docker compose up fallaría)')
    }

    const composeCmd = target.compose_cmd ?? 'docker compose'
    const docker = await execCmd(ssh, `${composeCmd} version --short 2>/dev/null || docker-compose --version 2>/dev/null`, {}, 15000)
    const dockerOut = (docker.stdout || docker.stderr || '').trim().split('\n')[0]
    add(docker.code === 0 && dockerOut ? 'ok' : 'fail', 'docker', dockerOut || `${composeCmd} no disponible`)

    const df = await execCmd(ssh, `df -Pk ${shQuote(target.path)} 2>/dev/null | awk 'NR==2{print $4}'`, {}, 15000)
    const freeKb = parseInt((df.stdout ?? '').trim(), 10)
    if (Number.isInteger(freeKb)) {
      const freeGb = (freeKb / 1024 / 1024).toFixed(1)
      add(freeKb < 1024 * 1024 ? 'warn' : 'ok', 'disco', `${freeGb} GB libres en ${target.path}`)
    }
  } finally {
    ssh.dispose()
  }

  if (target.health_url) {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 8000)
    try {
      const res = await fetch(target.health_url, { headers: target.health_headers ?? {}, signal: ctrl.signal })
      add(res.ok ? 'ok' : 'warn', 'health', `${target.health_url} → HTTP ${res.status} (estado actual, no post-deploy)`)
    } catch (err) {
      add('warn', 'health', `${target.health_url} → ${err.message} (estado actual, no post-deploy)`)
    } finally {
      clearTimeout(timer)
    }
  }

  return checks
}
