import { jest } from '@jest/globals'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

let serverMenuStep = 0
let envMenuStep = 0
let headerMenuStep = 0
let editMenuStep = 0
let editAction = 'advanced'
let serverMenuAction = 'add'
let transportChoice = 'stdio'
let wantsEnvChoice = true
let wantsHttpEnvChoice = false
let envStoreChoice = 'mcp'
let envVarName = 'TWENTY_API_KEY'
let agentGrantChoice = 'none'
let authChoice = 'bearer'
let tokenEnvName = 'TWENTYCRM_MCP_TOKEN'
let accessModeChoice = 'rw'
let advancedChoice = false
let headerValueMode = 'var'
let headerPrefix = 'Bearer'

jest.unstable_mockModule('inquirer', () => ({
  default: {
    prompt: jest.fn(async (questions) => {
      const message = String(questions[0].message ?? '')
      if (message === 'Servidores MCP:') {
        serverMenuStep += 1
        return { value: serverMenuStep === 1 ? serverMenuAction : 'done' }
      }
      if (message.startsWith('Nombre del servidor MCP')) return { value: 'twentycrm' }
      if (message.startsWith('Transporte de')) return { value: transportChoice }
      if (message === 'Comando:') return { value: 'npx' }
      if (message.startsWith('Argumentos')) return { value: '-y @twenty/mcp-server' }
      if (message.startsWith('¿El proceso necesita variables de entorno')) return { value: wantsEnvChoice }
      if (message.startsWith('¿Agregar variables de entorno al servidor')) return { value: wantsHttpEnvChoice }
      if (message === '¿variables de entorno?') {
        envMenuStep += 1
        return { value: envMenuStep === 1 ? 'add' : 'done' }
      }
      if (message.startsWith('Nombre (ej.')) {
        return { value: headerMenuStep > 0 ? 'Authorization' : envVarName }
      }
      if (message.startsWith('¿Dónde guardar')) return { value: envStoreChoice }
      if (message.startsWith('Valor de ') && !message.startsWith('Valor de Authorization')) return { value: 'secret-123' }
      if (message.startsWith('URL del servidor MCP')) return { value: 'http://localhost:3100/mcp' }
      if (message.startsWith('¿Cómo se autentica')) return { value: authChoice }
      if (message.startsWith('Nombre de variable de entorno para el token')) return { value: tokenEnvName }
      if (message.startsWith('Token de twentycrm')) return { value: 'Bearer token-123' }
      if (message.startsWith('Permisos de')) return { value: accessModeChoice }
      if (message.startsWith('¿Permitir que agentes usen escritura MCP')) return { value: agentGrantChoice }
      if (message.startsWith('¿Configuración avanzada')) return { value: advancedChoice }
      if (message === '¿headers?') {
        headerMenuStep += 1
        return { value: headerMenuStep === 1 ? 'add' : 'done' }
      }
      if (message === 'Valor de Authorization:') return { value: headerValueMode }
      if (message.startsWith('Prefijo opcional')) return { value: headerPrefix }
      if (message === 'Servidor a editar:') return { value: 'crm' }
      if (message.startsWith('¿Qué editar de')) {
        editMenuStep += 1
        return { value: editMenuStep === 1 ? editAction : 'done' }
      }
      if (message === 'Timeout ms:') return { value: '45000' }
      if (message.startsWith('Tools permitidas')) return { value: '*' }
      if (message.startsWith('Tools read-only')) return { value: 'get_*,list_*' }
      if (message.startsWith('¿Permitir escritura')) return { value: true }
      return { value: '' }
    }),
  },
}))

const { wizardMcpServers, DEFAULT_READ_ONLY_TOOLS } = await import('../../src/mcp/wizard.js')
const { upsertEnvFile } = await import('../../src/config/envFile.js')

function reset() {
  serverMenuStep = 0
  envMenuStep = 0
  headerMenuStep = 0
  editMenuStep = 0
  editAction = 'advanced'
  serverMenuAction = 'add'
  transportChoice = 'stdio'
  wantsEnvChoice = true
  wantsHttpEnvChoice = false
  envStoreChoice = 'mcp'
  envVarName = 'TWENTY_API_KEY'
  agentGrantChoice = 'none'
  authChoice = 'bearer'
  tokenEnvName = 'TWENTYCRM_MCP_TOKEN'
  accessModeChoice = 'rw'
  advancedChoice = false
  headerValueMode = 'var'
  headerPrefix = 'Bearer'
}

describe('wizardMcpServers — flujo rápido', () => {
  test('stdio: defaults de lectura+escritura y secreto en mcp.config.json', async () => {
    reset()
    const result = await wizardMcpServers({}, {}, { askFirst: false })
    expect(result.changed).toBe(true)
    expect(result.config.mcp.servers.twentycrm).toMatchObject({
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@twenty/mcp-server'],
      allowed_tools: ['*'],
      read_only_tools: [...DEFAULT_READ_ONLY_TOOLS],
      allow_write: true,
      timeout_ms: 30000,
      env: { TWENTY_API_KEY: '${mcp:servers.twentycrm.env.TWENTY_API_KEY}' },
    })
    expect(result.mcp.servers.twentycrm.env.TWENTY_API_KEY).toBe('secret-123')
    expect(result.envUpdates).toEqual({})
  })

  test('stdio: variable de entorno se guarda en .env y usa ${env:KEY}', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-mcp-env-'))
    try {
      reset()
      envStoreChoice = 'env'
      const result = await wizardMcpServers({}, {}, { askFirst: false, cwd: dir })
      expect(result.config.mcp.servers.twentycrm.env).toEqual({
        TWENTY_API_KEY: '${env:TWENTY_API_KEY}',
      })
      expect(result.mcp.servers?.twentycrm?.env?.TWENTY_API_KEY).toBeUndefined()
      expect(result.envUpdates).toEqual({ TWENTY_API_KEY: 'secret-123' })
      await upsertEnvFile(dir, result.envUpdates)
      expect(readFileSync(join(dir, '.env'), 'utf8')).toContain('TWENTY_API_KEY=secret-123')
      expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toContain('.env')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('http + Bearer token: rápido, guarda token en .env, normaliza Bearer y habilita escritura', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-mcp-bearer-'))
    try {
      reset()
      transportChoice = 'http'
      authChoice = 'bearer'
      envStoreChoice = 'env'
      tokenEnvName = 'TWENTY_API_TOKEN'
      const result = await wizardMcpServers({}, {}, { askFirst: false, cwd: dir })
      expect(result.config.mcp.servers.twentycrm).toMatchObject({
        transport: 'http',
        url: 'http://localhost:3100/mcp',
        allowed_tools: ['*'],
        read_only_tools: [...DEFAULT_READ_ONLY_TOOLS],
        allow_write: true,
        headers: { Authorization: 'Bearer ${env:TWENTY_API_TOKEN}' },
      })
      expect(result.config.mcp.servers.twentycrm.env).toBeUndefined()
      expect(result.mcp.servers).toBeUndefined()
      expect(result.envUpdates).toEqual({ TWENTY_API_TOKEN: 'token-123' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('http: variables de entorno (paso previo) y header personalizado que reutiliza una variable creada en la misma corrida', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-mcp-header-'))
    try {
      reset()
      transportChoice = 'http'
      wantsHttpEnvChoice = true
      envVarName = 'TWENTY_API_TOKEN'
      envStoreChoice = 'env'
      authChoice = 'custom'
      headerValueMode = 'var'
      headerPrefix = 'Bearer'
      const result = await wizardMcpServers({}, {}, { askFirst: false, cwd: dir })
      expect(result.config.mcp.servers.twentycrm.env).toEqual({
        TWENTY_API_TOKEN: '${env:TWENTY_API_TOKEN}',
      })
      expect(result.config.mcp.servers.twentycrm.headers).toEqual({
        Authorization: 'Bearer ${env:TWENTY_API_TOKEN}',
      })
      expect(result.mcp.servers).toBeUndefined()
      expect(result.envUpdates).toEqual({ TWENTY_API_TOKEN: 'secret-123' })
      expect(result.config.mcp.servers.twentycrm.allow_write).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('wizard ofrece otorgar mcp_write por rol al crear un server con escritura', async () => {
    reset()
    agentGrantChoice = 'programador,qa'
    const result = await wizardMcpServers({}, {}, { askFirst: false })
    expect(result.changed).toBe(true)
    expect(result.config.agents.capabilities.programador.grant).toEqual(['mcp_write'])
    expect(result.config.agents.capabilities.qa.grant).toEqual(['mcp_write'])
  })

  test('edición rápida: permite pasar read_only_tools vacío a defaults y activar allow_write', async () => {
    reset()
    serverMenuAction = 'edit'
    editAction = 'advanced'
    const config = {
      mcp: {
        servers: {
          crm: {
            transport: 'http',
            url: 'http://localhost:3100/mcp',
            allowed_tools: ['*'],
            read_only_tools: [],
            allow_write: false,
            timeout_ms: 30000,
          },
        },
      },
    }
    const result = await wizardMcpServers(config, {}, { askFirst: false })
    expect(result.changed).toBe(true)
    expect(result.config.mcp.servers.crm).toMatchObject({
      read_only_tools: ['get_*', 'list_*'],
      allow_write: true,
      timeout_ms: 45000,
      url: 'http://localhost:3100/mcp',
    })
  })
})
