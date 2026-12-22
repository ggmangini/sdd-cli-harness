import chalk from 'chalk'
import { NodeSSH } from 'node-ssh'
import { homedir } from 'os'
import { join } from 'path'
import { shQuote, assertSafeRef, assertSshKeyFile, hintSshError, sshDebug, ensureRemoteAuthorizedKey, ensureVpsRepoAccess, isRepoAuthError, repoAuthHint, resolveRepo, sanitizeToken, healthCheck, execCmd, applyProdExcludes } from './root.js'

export async function deploy(target, env, cwd, mcp, harness) {
  for (const f of ['host', 'user', 'path']) {
    if (!target[f]) throw new Error(`Target "${target.name}" sin campo requerido: ${f}`)
  }
  const branch = assertSafeRef(target.branch ?? 'main', 'branch')
  const ssh = new NodeSSH()
  const explicitKey = mcp.deploy?.ssh_key ?? target.ssh_key ?? mcp.github?.ssh_key_path
  const conn = { host: target.host, port: target.port ?? 22, username: target.user, readyTimeout: 15000 }
  if (explicitKey) conn.privateKeyPath = assertSshKeyFile(explicitKey, target.name)
  else if (!target.password) conn.privateKeyPath = join(homedir(), '.ssh', 'id_rsa')
  if (mcp.deploy?.passphrase ?? target.passphrase) conn.passphrase = mcp.deploy?.passphrase ?? target.passphrase
  const pwd = target.password ?? mcp.deploy?.password
  if (pwd) conn.password = pwd
  if (sshDebug.verbose) conn.debug = (msg) => console.log(chalk.gray(`  [ssh] ${String(msg).trim()}`))
  try {
    await ssh.connect(conn)
  } catch (err) {
    if (sshDebug.verbose && err?.stack) console.log(chalk.red(`  [ssh] ${err.stack}`))
    throw hintSshError(err)
  }

  try {
    // ssh-copy-id automático: si entramos con password, deja la .pub autorizada
    try {
      await ensureRemoteAuthorizedKey(ssh, target.name, explicitKey ?? join(homedir(), '.ssh', 'id_rsa'))
    } catch (err) {
      console.log(chalk.yellow(`  [${target.name}] no se pudo auto-instalar la llave: ${err.message}`))
    }
    const check = await execCmd(ssh, `[ -d ${shQuote(`${target.path}/.git`)} ] && echo "exists" || echo "missing"`)
    let repoUrl = resolveRepo(target, harness)
    if (mcp.github?.token) {
      try {
        const accessUrl = await ensureVpsRepoAccess(ssh, target, mcp, harness)
        if (accessUrl) repoUrl = accessUrl
      } catch (err) {
        throw err
      }
    }
    if (check.stdout.trim() === 'missing') {
      const ls = await execCmd(ssh, `ls -A ${shQuote(target.path)} 2>/dev/null | head -1`)
      if (ls.stdout.trim()) {
        const init = await execCmd(ssh, `git init && git remote add origin ${shQuote(repoUrl)} || git remote set-url origin ${shQuote(repoUrl)}`, { cwd: target.path })
        if (init.code !== 0) throw new Error(`git init/remote falló: ${init.stderr}`)
        const fetch0 = await execCmd(ssh, `git fetch origin ${shQuote(branch)} --depth 1`, { cwd: target.path })
        if (fetch0.code !== 0) {
          const raw = sanitizeToken(fetch0.stderr || fetch0.stdout, mcp.github?.token)
          if (isRepoAuthError(raw)) throw new Error(`git fetch falló (auth): ${raw} — ${repoAuthHint(target, harness)}`)
          throw new Error(`git fetch falló: ${raw}`)
        }
        const co0 = await execCmd(ssh, `git checkout -B ${shQuote(branch)} origin/${shQuote(branch)}`, { cwd: target.path })
        if (co0.code !== 0) throw new Error(`git checkout ${branch} falló: ${co0.stderr}`)
      } else {
        const clone = await execCmd(ssh, `git clone --recurse-submodules -b ${shQuote(branch)} ${shQuote(repoUrl)} ${shQuote(target.path)}`)
        if (clone.code !== 0) {
          const raw = sanitizeToken(clone.stderr || clone.stdout, mcp.github?.token)
          if (isRepoAuthError(raw)) throw new Error(`git clone falló (auth): ${raw} — ${repoAuthHint(target, harness)}`)
          throw new Error(`git clone falló: ${raw}`)
        }
      }
    } else {
      const fetch = await execCmd(ssh, 'git fetch --prune origin', { cwd: target.path })
      if (fetch.code !== 0) {
        const raw = sanitizeToken(fetch.stderr || fetch.stdout, mcp.github?.token)
        if (isRepoAuthError(raw)) throw new Error(`git fetch falló (auth): ${raw} — ${repoAuthHint(target, harness)}`)
        throw new Error(`git fetch falló: ${raw}`)
      }
      const co = await execCmd(ssh, `git checkout ${shQuote(branch)}`, { cwd: target.path })
      if (co.code !== 0) throw new Error(`git checkout ${branch} falló: ${co.stderr}`)
      const pull = await execCmd(ssh, `git pull --ff-only origin ${shQuote(branch)}`, { cwd: target.path })
      if (pull.code !== 0) throw new Error(`git pull falló (¿cambios locales en servidor?): ${pull.stderr}`)
      const sub = await execCmd(ssh, 'git submodule update --init --recursive', { cwd: target.path })
      if (sub.code !== 0) throw new Error(`submodule update falló: ${sub.stderr}`)
    }

    // Filtro prod (igual que root): el repo conserva todo, el servidor solo runtime
    await applyProdExcludes(ssh, target)

    if (target.compose_file) {
      const cmd = target.compose_cmd ?? 'docker compose'
      let up = await execCmd(ssh,
        `${cmd} -f ${shQuote(target.compose_file)} up -d --build`,
        { cwd: target.path }
      )
      if (up.code !== 0 && !target.compose_cmd) {
        up = await execCmd(ssh, `docker-compose -f ${shQuote(target.compose_file)} up -d --build`, { cwd: target.path })
      }
      if (up.code !== 0) throw new Error(`docker compose up falló: ${up.stderr || up.stdout}`)
    } else if (target.restart_cmd) {
      const rs = await execCmd(ssh, target.restart_cmd, { cwd: target.path })
      if (rs.code !== 0) throw new Error(`restart_cmd falló: ${rs.stderr}`)
    } else {
      console.log(chalk.yellow('  [panel] sin compose_file ni restart_cmd: solo git pull, sin reinicio'))
    }

    await healthCheck(target.health_url, target.health_headers ?? {})
    console.log(chalk.gray('  [panel] deploy completado'))
  } finally {
    ssh.dispose()
  }
}

export async function rollback(target, tag, cwd, mcp, harness) {
  assertSafeRef(tag, 'tag')
  const branch = assertSafeRef(target.branch ?? 'main', 'branch')
  const ssh = new NodeSSH()
  const explicitKey2 = mcp.deploy?.ssh_key ?? target.ssh_key ?? mcp.github?.ssh_key_path
  const conn2 = { host: target.host, port: target.port ?? 22, username: target.user, readyTimeout: 15000 }
  if (explicitKey2) conn2.privateKeyPath = assertSshKeyFile(explicitKey2, target.name)
  else if (!target.password) conn2.privateKeyPath = join(homedir(), '.ssh', 'id_rsa')
  if (mcp.deploy?.passphrase ?? target.passphrase) conn2.passphrase = mcp.deploy?.passphrase ?? target.passphrase
  const pwd2 = target.password ?? mcp.deploy?.password
  if (pwd2) conn2.password = pwd2
  if (sshDebug.verbose) conn2.debug = (msg) => console.log(chalk.gray(`  [ssh] ${String(msg).trim()}`))
  try {
    await ssh.connect(conn2)
  } catch (err) {
    if (sshDebug.verbose && err?.stack) console.log(chalk.red(`  [ssh] ${err.stack}`))
    throw hintSshError(err)
  }
  try {
    const fetch = await execCmd(ssh, 'git fetch --tags origin', { cwd: target.path })
    if (fetch.code !== 0) throw new Error(`git fetch --tags falló: ${fetch.stderr}`)
    const co = await execCmd(ssh, `git checkout ${shQuote(tag)}`, { cwd: target.path })
    if (co.code !== 0) throw new Error(`git checkout ${tag} falló: ${co.stderr}`)
    await applyProdExcludes(ssh, target)
    if (target.compose_file) {
      const cmd = target.compose_cmd ?? 'docker compose'
      const up = await execCmd(ssh, `${cmd} -f ${shQuote(target.compose_file)} up -d --build`, { cwd: target.path })
      if (up.code !== 0) throw new Error(`docker compose up falló: ${up.stderr}`)
    } else if (target.restart_cmd) {
      const rs = await execCmd(ssh, target.restart_cmd, { cwd: target.path })
      if (rs.code !== 0) throw new Error(`restart_cmd falló: ${rs.stderr}`)
    }
    await healthCheck(target.health_url, target.health_headers ?? {})
    console.log(chalk.gray(`  [panel] rollback a ${tag} completado (próximo deploy vuelve a ${branch})`))
  } finally {
    ssh.dispose()
  }
}
