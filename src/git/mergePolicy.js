// Política de merge del proyecto, separada de la detección de credenciales.
//
//   pr    → exige GitHub; nunca cae a merge local en silencio.
//   local → merge local aunque haya token (el proyecto lo decidió).
//   ausente → comportamiento histórico: PR si hay GitHub, local con aviso.
//
// Es puro para poder testearlo sin Git ni red.

export function resolveMergeMode(project = {}, { githubReady = false } = {}) {
  const policy = project?.merge_policy
  if (policy === 'pr') {
    if (githubReady) return { mode: 'pr', policy, implicit: false }
    return {
      mode: 'blocked',
      policy,
      implicit: false,
      reason:
        'merge_policy=pr exige project.github_repo y credenciales de GitHub en mcp.config.json',
      action: 'harness setup',
    }
  }
  if (policy === 'local') {
    return { mode: 'local', policy, implicit: false, warn: false }
  }
  if (githubReady) return { mode: 'pr', policy: null, implicit: true }
  return {
    mode: 'local',
    policy: null,
    implicit: true,
    warn: 'GitHub no configurado: se usará merge local. Para PR: harness setup',
  }
}

export function isGithubPolicy(project = {}) {
  return project?.merge_policy === 'pr'
}
