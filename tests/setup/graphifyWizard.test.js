import { jest } from '@jest/globals'

jest.unstable_mockModule('inquirer', () => ({
  default: {
    prompt: jest.fn(async (questions) => {
      const question = questions[0]
      if (question.name === 'value') return { value: true }
      if (question.name === 'contextWindow') return { contextWindow: '1000000' }
      if (question.name === 'contextFraction') return { contextFraction: 0.15 }
      if (question.name === 'maxItems') return { maxItems: '12' }
      return { [question.name]: '' }
    }),
  },
}))

const { wizardGraphify } = await import('../../src/commands/setup.js')

describe('setup — wizard Graphify', () => {
  test('usa la respuesta por nombre de prompt y no serializa null', async () => {
    const result = await wizardGraphify({ graphify: { enabled: true } })
    expect(result.enabled).toBe(true)
    expect(result.context.context_window_tokens).toBe(1000000)
    expect(result.context.max_context_fraction).toBe(0.15)
    expect(result.context.max_items).toBe(12)
    expect(JSON.stringify(result.context)).not.toContain('null')
  })
})
