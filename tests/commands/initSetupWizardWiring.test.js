import { readFileSync } from 'fs'
import { join } from 'path'

const root = process.cwd()
const read = rel => readFileSync(join(root, rel), 'utf8')

describe('init/setup — wiring de MCP y credenciales', () => {
  test('init importa y llama a wizards de credenciales y servidores MCP; permite editar Jira existente', () => {
    const src = read('src/commands/init.js')
    expect(src).toContain("from '../config/secretsWizard.js'")
    expect(src).toContain("from '../mcp/wizard.js'")
    expect(src).toContain('wizardMcpSecrets(')
    expect(src).toContain('wizardMcpServers(')
    expect(src).toContain('¿Mantener credenciales actuales de Jira?')
    expect(src).toContain('saveMcpConfig(mcp, cwd)')
  })

  test('setup expone secciones de servidores MCP y credenciales/APIs y persiste mcp.servers en plan', () => {
    const src = read('src/commands/setup.js')
    expect(src).toContain("from '../config/secretsWizard.js'")
    expect(src).toContain("from '../mcp/wizard.js'")
    expect(src).toContain("value: 'mcp_servers'")
    expect(src).toContain("value: 'secrets'")
    expect(src).toContain('wizardMcpServers(nextConfig, nextMcp')
    expect(src).toContain('wizardMcpSecrets(nextMcp')
    expect(src).toContain("setDecision(planDoc, 'mcp.servers'")
    expect(src).toContain("decisions['mcp.servers']")
  })

  test('setup guarda cada sección al confirmarla (no al salir) y usa menú por lista', () => {
    const src = read('src/commands/setup.js')
    expect(src).toContain('¿Guardar estos cambios ahora?')
    expect(src).toContain('persistSection')
    expect(src).toContain('saveMcpConfig(nextMcp, cwd)')
    expect(src).toContain("promptList('setup_section', '¿Qué querés completar o cambiar?'")
    expect(src).toContain("{ name: 'Listo', value: DONE }")
    expect(src).not.toContain('promptCheckbox')
    expect(src).not.toContain('selected.includes')
  })
})
