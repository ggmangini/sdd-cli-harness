import { evaluateCapabilities, requiredCapabilityProblems } from '../../src/setup/capabilities.js'
import { resolveMergeMode } from '../../src/git/mergePolicy.js'

const complete = {
  config: {
    project: { jira_project: 'CRM', github_repo: 'acme/crm' },
    deploy: { enabled: true, targets: [{ name: 'prod', adapter: 'root' }] },
    integrations: { n8n: { enabled: false, workflows: [] } },
  },
  mcp: {
    jira: { base_url: 'https://acme.atlassian.net', email: 'dev@acme.com', token: 't' },
    github: { token: 'gh' },
  },
  mcpPresent: true,
}

describe('capacidades', () => {
  test('todo configurado: sin problemas requeridos', () => {
    const caps = evaluateCapabilities(complete)
    expect(requiredCapabilityProblems(caps)).toEqual([])
    expect(caps.find(c => c.id === 'github').status).toBe('ready')
  })

  test('merge_policy=pr sin GitHub es un problema requerido', () => {
    const caps = evaluateCapabilities({
      ...complete,
      config: { ...complete.config, project: { jira_project: 'CRM', merge_policy: 'pr' } },
      mcp: { jira: complete.mcp.jira },
    })
    const problems = requiredCapabilityProblems(caps)
    expect(problems.map(p => p.id)).toContain('github')
  })

  test('n8n habilitado sin credenciales es un problema requerido', () => {
    const caps = evaluateCapabilities({
      ...complete,
      config: {
        ...complete.config,
        integrations: { n8n: { enabled: true, workflows: ['wf'] } },
      },
    })
    expect(requiredCapabilityProblems(caps).map(p => p.id)).toContain('n8n')
  })

  test('deploy deshabilitado no bloquea', () => {
    const caps = evaluateCapabilities({
      ...complete,
      config: { ...complete.config, deploy: { enabled: false, targets: [] } },
    })
    expect(caps.find(c => c.id === 'deploy').status).toBe('disabled')
    expect(requiredCapabilityProblems(caps)).toEqual([])
  })

  test('sin mcp.config.json Jira no se exige (CI)', () => {
    const caps = evaluateCapabilities({
      ...complete,
      mcp: {},
      mcpPresent: false,
    })
    expect(requiredCapabilityProblems(caps).map(p => p.id)).not.toContain('jira')
  })

  test('un secreto de GitHub presente enmascara el estado, nunca el valor', () => {
    const caps = evaluateCapabilities(complete)
    const github = caps.find(c => c.id === 'github')
    expect(github.detail).toContain('acme/crm')
    expect(github.detail).not.toContain('gh')
  })
})

describe('merge policy', () => {
  test('pr sin credenciales queda bloqueado', () => {
    expect(resolveMergeMode({ merge_policy: 'pr' }, { githubReady: false }).mode).toBe('blocked')
  })

  test('pr con credenciales usa PR', () => {
    expect(resolveMergeMode({ merge_policy: 'pr' }, { githubReady: true }).mode).toBe('pr')
  })

  test('local nunca usa PR aunque haya token', () => {
    expect(resolveMergeMode({ merge_policy: 'local' }, { githubReady: true }).mode).toBe('local')
  })

  test('sin política: PR si hay GitHub, local con aviso si no', () => {
    expect(resolveMergeMode({}, { githubReady: true }).mode).toBe('pr')
    const local = resolveMergeMode({}, { githubReady: false })
    expect(local.mode).toBe('local')
    expect(local.warn).toBeTruthy()
  })
})
