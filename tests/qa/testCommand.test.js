import { resolveTestCommand, interpolateTicket, commandRunsPlaywright } from '../../src/qa/testCommand.js'

describe('resolveTestCommand', () => {
  test('precedencia flag > config > harness:test > scripts.test', () => {
    const pkg = { scripts: { test: 'npm test', 'harness:test': 'npm run verify' } }

    expect(resolveTestCommand({ flag: 'flag-cmd', config: 'config-cmd', pkg })).toBe('flag-cmd')
    expect(resolveTestCommand({ flag: '', config: 'config-cmd', pkg })).toBe('config-cmd')
    expect(resolveTestCommand({ flag: '', config: '', pkg })).toBe('npm run harness:test')
    expect(resolveTestCommand({ flag: '', config: '', pkg: { scripts: { test: 'npm test' } } })).toBe('npm run test')
  })

  test('ejecuta scripts de package.json vía npm, no el cuerpo suelto', () => {
    const cmd = resolveTestCommand({ pkg: { scripts: { test: 'playwright test' } } })
    expect(cmd).toBe('npm run test')
    expect(cmd).not.toContain('playwright')
  })

  test('sin fuentes devuelve vacío', () => {
    expect(resolveTestCommand({})).toBe('')
    expect(resolveTestCommand({ pkg: { scripts: {} } })).toBe('')
  })

  test('ignora valores en blanco', () => {
    expect(resolveTestCommand({
      flag: '   ',
      config: '  ',
      pkg: { scripts: { 'harness:test': '  ', test: 'npm test' } },
    })).toBe('npm run test')
  })

  test('A-34: interpola ${TICKET} en config/flag y valida el ID', () => {
    expect(interpolateTicket('npm test -- ${TICKET}', 'PROJ-123')).toBe('npm test -- PROJ-123')
    expect(interpolateTicket('npm test -- {{ticket}}', 'PROJ-123')).toBe('npm test -- PROJ-123')
    expect(resolveTestCommand({
      config: 'npm test -- --testPathPattern=${TICKET}',
      ticketId: 'PROJ-123',
    })).toBe('npm test -- --testPathPattern=PROJ-123')
    expect(() => interpolateTicket('npm test -- ${TICKET}', 'PROJ;rm -rf /'))
      .toThrow(/ticketId inválido/)
  })

  test('detecta Playwright directo y a través de scripts npm encadenados', () => {
    const pkg = {
      scripts: {
        test: 'npm run test:unit && npm run test:e2e',
        'test:e2e': 'playwright test',
      },
    }
    expect(commandRunsPlaywright('npx playwright test', pkg)).toBe(true)
    expect(commandRunsPlaywright('npm run test', pkg)).toBe(true)
    expect(commandRunsPlaywright('npm test', pkg)).toBe(true)
    expect(commandRunsPlaywright('npm run test:unit', { scripts: { 'test:unit': 'jest' } })).toBe(false)
    expect(commandRunsPlaywright('npm run missing', pkg)).toBe(false)
  })
})
