import { needsTicketDecision } from '../../src/commands/start.js'

describe('decisiones de tickets propuestos', () => {
  test('sin create o sin harness_ready queda pendiente', () => {
    expect(needsTicketDecision({ create: null })).toBe(true)
    expect(needsTicketDecision({})).toBe(true)
    expect(needsTicketDecision({ create: true, harness_ready: null })).toBe(true)
  })

  test('decisiones completas no quedan pendientes', () => {
    expect(needsTicketDecision({ create: false })).toBe(false)
    expect(needsTicketDecision({ create: true, harness_ready: false })).toBe(false)
    expect(needsTicketDecision({ create: true, harness_ready: true })).toBe(false)
  })
})
