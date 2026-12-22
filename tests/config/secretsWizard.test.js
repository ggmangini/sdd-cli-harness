import {
  isSecretKey,
  maskSecretValue,
  secretSections,
  summarizeMcpSecrets,
  setSecretField,
  deleteSecretField,
} from '../../src/config/secretsWizard.js'

describe('secretsWizard — helpers puros', () => {
  test('isSecretKey detecta claves sensibles sin ocultar URLs/emails', () => {
    expect(isSecretKey('token')).toBe(true)
    expect(isSecretKey('api_key')).toBe(true)
    expect(isSecretKey('password')).toBe(true)
    expect(isSecretKey('base_url')).toBe(false)
    expect(isSecretKey('email')).toBe(false)
    expect(maskSecretValue('token', 'abc123')).toBe('(configurado)')
    expect(maskSecretValue('base_url', 'https://x')).toBe('https://x')
    expect(maskSecretValue('token', '')).toBe('(vacío)')
  })

  test('edita/elimina campos y resume secciones sin exponer secretos', () => {
    let mcp = { jira: { base_url: 'https://x', email: 'a@b.c', token: 'secreto' } }
    expect(secretSections(mcp)).toEqual(['jira'])
    let summary = summarizeMcpSecrets(mcp).join('\n')
    expect(summary).toContain('base_url=https://x')
    expect(summary).toContain('token=(configurado)')
    expect(summary).not.toContain('secreto')

    mcp = setSecretField(mcp, 'github', 'token', 'ghp_x')
    expect(mcp.github.token).toBe('ghp_x')
    mcp = setSecretField(mcp, 'jira', 'email', 'nuevo@b.c')
    expect(mcp.jira.email).toBe('nuevo@b.c')
    mcp = deleteSecretField(mcp, 'jira', 'token')
    expect(mcp.jira.token).toBeUndefined()
    expect(mcp.jira.base_url).toBe('https://x')
  })

  test('secciones anidadas (servers MCP) no se exponen ni editan en el wizard genérico', () => {
    const mcp = {
      jira: { base_url: 'https://x', email: 'a@b.c', token: 'secreto-jira' },
      servers: { crm: { env: { API_TOKEN: 'secreto-mcp' } } },
    }
    expect(secretSections(mcp)).toEqual(['jira'])
    const summary = summarizeMcpSecrets(mcp).join('\n')
    expect(summary).toContain('jira:')
    expect(summary).not.toContain('secreto-mcp')
    expect(summary).not.toContain('servers')
    expect(maskSecretValue('crm', { env: { API_TOKEN: 'x' } })).toBe('(objeto)')
    expect(maskSecretValue('token', { nested: 'x' })).toBe('(configurado)')
  })
})
