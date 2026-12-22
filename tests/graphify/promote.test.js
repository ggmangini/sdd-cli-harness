import { resolvePromoteAction } from '../../src/graphify/promote.js'

describe('promote — decisión no interactiva', () => {
  test('--approve equivale a A', () => {
    expect(resolvePromoteAction({ approve: true, interactive: false })).toBe('A')
  })

  test('sin TTY y sin --approve falla claro', () => {
    expect(() => resolvePromoteAction({ approve: false, interactive: false }))
      .toThrow(/--approve/)
  })

  test('con TTY deja que inquirer pregunte', () => {
    expect(resolvePromoteAction({ approve: false, interactive: true })).toBe(null)
  })
})
