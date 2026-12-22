// ─── Verificación de un tag de versión ya existente ──────────────────────────
// A-19: el bug histórico creaba el tag en origin/<base> (antes del trabajo) y
// luego el CLI declaraba "Tag creado". Un tag preexistente solo es válido si
// apunta al commit del bump, cuyo mensaje es `chore(<T>): bump <tag>`.
//
// Sin red: si el ref no está local, se intenta fetch --tags; si tampoco está,
// se falla con instrucciones en vez de aceptar un tag fantasma.

export async function verifyExistingTag({ git, tag }) {
  let sha = (await git.raw(['rev-parse', '--verify', `refs/tags/${tag}^{}`]).catch(() => '')).trim()
  if (!sha) {
    await git.fetch('origin', ['--tags']).catch(() => {})
    sha = (await git.raw(['rev-parse', '--verify', `refs/tags/${tag}^{}`]).catch(() => '')).trim()
  }
  if (!sha) {
    throw new Error(
      `el tag ${tag} está registrado pero no existe localmente; bórralo del estado o re-créalo`
    )
  }
  const message = (await git.raw(['log', '-1', '--format=%s', sha]).catch(() => '')).trim()
  const version = String(tag ?? '').replace(/^v/, '')
  const accepted = [`bump ${tag}`, `bump ${version}`]
  if (!accepted.some(marker => message.includes(marker))) {
    throw new Error(
      `el tag ${tag} apunta a ${sha.slice(0, 7)} ("${message}"), no al commit del bump. ` +
      `Bórralo o sube la versión y re-corre.`
    )
  }
  return sha
}
