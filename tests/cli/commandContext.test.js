import { readFileSync } from 'fs'
import { join } from 'path'
import { COMMAND_CONTEXT, commandPolicy } from '../../src/cli/commandContext.js'

const bin = readFileSync(join(process.cwd(), 'bin', 'harness.js'), 'utf8')
const commandNames = [...bin.matchAll(/\.command\('([^' ]+)/g)].map(m => m[1])

describe('cobertura de contexto de comandos', () => {
  test('todo comando del CLI tiene política de ticket/branch', () => {
    const missing = commandNames.filter(name => !commandPolicy(name))
    expect(missing).toEqual([])
  })

  test('las políticas usan valores válidos', () => {
    for (const [name, policy] of Object.entries(COMMAND_CONTEXT)) {
      expect(['arg', 'optional', 'active', 'none']).toContain(policy.ticket)
      expect(['switch', 'require', 'read', 'display', 'none']).toContain(policy.branch)
      expect(name).toBeTruthy()
    }
  })

  test('comandos críticos quedan clasificados correctamente', () => {
    expect(commandPolicy('qa-validate')).toMatchObject({ ticket: 'optional', branch: 'require' })
    expect(commandPolicy('doctor')).toMatchObject({ ticket: 'optional', branch: 'read' })
    expect(commandPolicy('resume')).toMatchObject({ ticket: 'optional', branch: 'switch' })
    expect(commandPolicy('status')).toMatchObject({ ticket: 'active', branch: 'display' })
    expect(commandPolicy('list')).toMatchObject({ ticket: 'none', branch: 'none' })
  })
})
