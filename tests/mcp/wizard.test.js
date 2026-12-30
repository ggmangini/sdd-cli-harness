import {
  validateMcpServerName,
  parseArgsInput,
  parseToolPatternsInput,
  mcpSecretRef,
  setMcpServerSecret,
  deleteMcpServerSecret,
  buildMcpServerRecord,
  deleteMcpServerEntries,
  summarizeMcpServer,
  defaultTokenEnvName,
  DEFAULT_READ_ONLY_TOOLS,
  grantMcpWrite,
  revokeMcpWrite,
} from '../../src/mcp/wizard.js'

describe('MCP wizard — helpers puros', () => {
  test('valida nombre de servidor', () => {
    expect(validateMcpServerName('crm')).toBeNull()
    expect(validateMcpServerName('crm-2_test')).toBeNull()
    expect(validateMcpServerName('')).toBeTruthy()
    expect(validateMcpServerName('crm.prod')).toBeTruthy()
    expect(validateMcpServerName('a b')).toBeTruthy()
  })

  test('parsea args desde JSON array o línea con comillas', () => {
    expect(parseArgsInput('["-y","mcp-server","--x"]')).toEqual(['-y', 'mcp-server', '--x'])
    expect(parseArgsInput('npx -y "mi server" --flag \'valor con espacio\''))
      .toEqual(['npx', '-y', 'mi server', '--flag', 'valor con espacio'])
    expect(parseArgsInput('')).toEqual([])
  })

  test('normaliza patrones de tools y fallback', () => {
    expect(parseToolPatternsInput('get_*, list_* ,get_*')).toEqual(['get_*', 'list_*'])
    expect(parseToolPatternsInput('', { fallback: ['*'] })).toEqual(['*'])
    expect(parseToolPatternsInput('  ', { fallback: [] })).toEqual([])
  })

  test('secretos de servidor van a mcp.config.json con ref ${mcp:...}', () => {
    const ref = mcpSecretRef('crm', 'env', 'API_TOKEN')
    expect(ref).toBe('${mcp:servers.crm.env.API_TOKEN}')
    let mcp = setMcpServerSecret({}, 'crm', 'env', 'API_TOKEN', 's3cr3t')
    expect(mcp.servers.crm.env.API_TOKEN).toBe('s3cr3t')
    mcp = deleteMcpServerSecret(mcp, 'crm', 'env', 'API_TOKEN')
    expect(mcp.servers.crm.env.API_TOKEN).toBeUndefined()
  })

  test('buildMcpServerRecord valida transporte y normaliza tools/timeout', () => {
    const ok = buildMcpServerRecord({
      name: 'crm', transport: 'stdio', command: 'npx', args: '-y server',
      timeout_ms: 30000, allowed_tools: ['get_*'], read_only_tools: ['get_*'],
      env: { API_TOKEN: mcpSecretRef('crm', 'env', 'API_TOKEN') },
    })
    expect(ok.ok).toBe(true)
    expect(ok.server).toMatchObject({
      transport: 'stdio', command: 'npx', args: ['-y', 'server'],
      timeout_ms: 30000, allowed_tools: ['get_*'], read_only_tools: ['get_*'],
      allow_write: false,
      env: { API_TOKEN: '${mcp:servers.crm.env.API_TOKEN}' },
    })
    const bad = buildMcpServerRecord({ name: 'x y', transport: 'stdio', command: '' })
    expect(bad.ok).toBe(false)
    expect(bad.errors.join(' ')).toMatch(/name:/)
    expect(bad.errors.join(' ')).toMatch(/command/)
    const http = buildMcpServerRecord({
      name: 'api', transport: 'http', url: 'https://mcp.example.com',
      headers: { Authorization: '${mcp:servers.api.headers.Authorization}' },
    })
    expect(http.ok).toBe(true)
    expect(http.server.url).toBe('https://mcp.example.com')
    expect(http.server.headers.Authorization).toContain('${mcp:')
    expect(buildMcpServerRecord({ name: 'api', transport: 'http', url: 'ftp://x' }).ok).toBe(false)
  })

  test('deleteMcpServerEntries elimina de config y mcp.config; summarize muestra endpoint sin secretos', () => {
    const config = { mcp: { servers: {
      crm: { transport: 'stdio', command: 'npx', args: ['server'], allowed_tools: ['*'], read_only_tools: ['get_*'], allow_write: false, env: { TOKEN: '${mcp:servers.crm.env.TOKEN}' } },
    } } }
    const mcp = { servers: { crm: { env: { TOKEN: 'valor-secreto' } } } }
    const summary = summarizeMcpServer(config, 'crm')
    expect(summary).toContain('crm [stdio] npx server')
    expect(summary).not.toContain('valor-secreto')
    const res = deleteMcpServerEntries(config, mcp, 'crm')
    expect(res.config.mcp.servers.crm).toBeUndefined()
    expect(res.mcp.servers).toBeUndefined()
  })

  test('defaults rápidos: nombre de variable de token y patrones read-only comunes', () => {
    expect(defaultTokenEnvName('TwentyCRM_MCP')).toBe('TWENTY_CRM_MCP_TOKEN')
    expect(defaultTokenEnvName('crm')).toBe('CRM_TOKEN')
    expect(defaultTokenEnvName('api-token')).toBe('API_TOKEN')
    expect(DEFAULT_READ_ONLY_TOOLS).toContain('get_*')
    expect(DEFAULT_READ_ONLY_TOOLS).toContain('list_*')
    expect(DEFAULT_READ_ONLY_TOOLS).not.toContain('*')
  })

  test('grant/revoke mcp_write por rol sin pisar otras capabilities', () => {
    const base = { agents: { capabilities: { programador: { grant: ['mcp_write'], deny: [] } } } }
    const granted = grantMcpWrite(base, ['qa', 'implementer', 'qa'])
    expect(granted.agents.capabilities.qa.grant).toEqual(['mcp_write'])
    expect(granted.agents.capabilities.implementer.grant).toEqual(['mcp_write'])
    expect(granted.agents.capabilities.programador.grant).toEqual(['mcp_write'])
    const revoked = revokeMcpWrite(granted, ['qa'])
    expect(revoked.agents.capabilities.qa.grant).toEqual([])
    expect(revoked.agents.capabilities.qa.deny).toContain('mcp_write')
    expect(revoked.agents.capabilities.programador.grant).toEqual(['mcp_write'])
    const regranted = grantMcpWrite(revoked, ['qa'])
    expect(regranted.agents.capabilities.qa.deny).not.toContain('mcp_write')
    const allRevoked = revokeMcpWrite(granted)
    expect(Object.values(allRevoked.agents.capabilities).every(c => !c.grant.includes('mcp_write'))).toBe(true)
  })
})
