import chalk from 'chalk'

// ─── Estado de capacidades ──────────────────────────────────────────────────
// Solo lee. No escribe secretos ni config. `required` indica si el estado
// bloquea el flujo declarado por el proyecto (p. ej. merge_policy=pr).

export function evaluateCapabilities({ config = {}, mcp = {}, mcpPresent = true } = {}) {
  const project = config.project ?? {}
  const out = []

  const jiraReady = Boolean(
    project.jira_project &&
    mcp.jira?.base_url &&
    mcp.jira?.email &&
    mcp.jira?.token
  )
  out.push({
    id: 'jira',
    label: 'Jira',
    status: jiraReady ? 'ready' : 'missing',
    detail: jiraReady
      ? `${project.jira_project} (${mcp.jira.base_url})`
      : [
        !mcpPresent ? 'mcp.config.json ausente (no evaluado)' : null,
        !project.jira_project ? 'falta project.jira_project' : null,
        mcpPresent && !mcp.jira ? 'falta mcp.jira' : null,
      ].filter(Boolean).join(' · '),
    action: jiraReady || !mcpPresent ? null : 'harness setup',
    // Sin mcp en el entorno (p. ej. CI) no se puede exigir Jira: solo se
    // evalúa cuando el archivo existe.
    required: mcpPresent,
  })

  const githubRepo = String(project.github_repo ?? '').trim()
  const githubCred = mcp.github?.token || mcp.github?.ssh_key_path
  const policy = project.merge_policy
  const githubRequired = policy === 'pr'
  let githubStatus = 'no configurado'
  let githubDetail = 'sin repo ni credenciales'
  if (githubRepo && githubCred) {
    githubStatus = 'ready'
    githubDetail = `${githubRepo} · ${mcp.github?.token ? 'token' : 'ssh'}`
  } else if (githubRepo) {
    githubStatus = 'incomplete'
    githubDetail = `${githubRepo} · falta token/ssh`
  } else if (githubCred) {
    githubStatus = 'incomplete'
    githubDetail = 'credencial presente · falta project.github_repo'
  }
  out.push({
    id: 'github',
    label: 'GitHub',
    status: githubStatus,
    detail: githubDetail,
    action: githubStatus === 'ready' ? null : 'harness setup',
    required: githubRequired,
  })

  const deploy = config.deploy ?? {}
  const targets = deploy.targets ?? []
  let deployStatus = 'ready'
  let deployDetail = `${targets.length} target(s)`
  if (deploy.enabled === false) {
    deployStatus = 'disabled'
    deployDetail = 'no aplica (enabled=false)'
  } else if (targets.length === 0) {
    deployStatus = 'no-targets'
    deployDetail = 'sin targets'
  }
  out.push({
    id: 'deploy',
    label: 'Deploy',
    status: deployStatus,
    detail: deployDetail,
    action: deployStatus === 'no-targets' ? 'harness setup' : null,
    required: false,
  })

  const n8n = config.integrations?.n8n ?? {}
  let n8nStatus = 'disabled'
  let n8nDetail = 'deshabilitado'
  let n8nAction = null
  if (n8n.enabled) {
    if (mcp.n8n?.url && mcp.n8n?.api_key) {
      n8nStatus = 'ready'
      n8nDetail = `${(n8n.workflows ?? []).length} workflow(s)`
    } else {
      n8nStatus = 'incomplete'
      n8nDetail = 'habilitado sin credenciales (mcp.n8n)'
      n8nAction = 'harness setup'
    }
  }
  out.push({
    id: 'n8n',
    label: 'n8n',
    status: n8nStatus,
    detail: n8nDetail,
    action: n8nAction,
    required: n8n.enabled === true,
  })

  return out
}

const COLORS = {
  ready: chalk.green,
  missing: chalk.yellow,
  incomplete: chalk.yellow,
  'no-targets': chalk.gray,
  disabled: chalk.gray,
}

export function printCapabilities(caps) {
  console.log(chalk.cyan('\n── Capacidades ─────────────────────────────────────\n'))
  for (const cap of caps) {
    const color = COLORS[cap.status] ?? chalk.gray
    const flag = cap.required && cap.status !== 'ready' && cap.status !== 'disabled'
      ? chalk.red(' ✗')
      : ''
    console.log(`  ${cap.label.padEnd(8)} ${color(cap.status.padEnd(12))} ${cap.detail}${flag}`)
    if (cap.action && cap.required) console.log(chalk.gray(`           Acción: ${cap.action}`))
  }
  console.log()
}

export function requiredCapabilityProblems(caps) {
  return (caps ?? []).filter(cap => cap.required && cap.status !== 'ready' && cap.status !== 'disabled')
}
