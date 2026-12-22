import { Plugin } from '@opencode/plugin'
import { resolveTicket, upsertQuestion, cancelQuestion } from './questions.mjs'

// Captura de preguntas del leader en OpenCode. Toda la lógica de estado,
// lock, dedupe e historial vive en `questions.mjs` para no duplicarla.
export default Plugin.define({
  id: 'harness-questions',
  async setup(ctx) {
    const controller = new AbortController()
    void (async () => {
      for await (const event of ctx.event.subscribe({
        types: ['form.created', 'form.replied', 'form.cancelled'],
        signal: controller.signal,
      })) {
        const ticket = resolveTicket(process.cwd())
        if (!ticket) continue
        if (event.type === 'form.created') {
          await upsertQuestion(ticket, event.data?.form, undefined, process.cwd())
        } else if (event.type === 'form.replied') {
          await upsertQuestion(
            ticket,
            event.data?.form ?? { id: event.data?.id, sessionID: event.data?.sessionID },
            event.data?.answer,
            process.cwd(),
          )
        } else if (event.type === 'form.cancelled') {
          await cancelQuestion(ticket, event.data?.id, process.cwd())
        }
      }
    })().catch(() => {})
    return () => controller.abort()
  },
})
