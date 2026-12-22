import chalk from 'chalk'
import { getActive, getByJiraId } from '../state/featureList.js'
import {
  askQuestion,
  answerQuestion,
  consumeQuestion,
  consumeAnsweredQuestions,
  collectQuestions,
} from '../state/questions.js'

async function resolveTicket(ticketId, cwd) {
  if (ticketId) {
    const found = await getByJiraId(ticketId, cwd)
    if (!found) throw new Error(`Feature no encontrado: ${ticketId}. Revisa feature_list.json.`)
    return found.jira_id
  }
  const active = await getActive(cwd)
  if (!active) throw new Error('No active feature. Pasa --ticket <ID> o activa uno con harness start.')
  return active.jira_id
}

function publicView(view) {
  return {
    open: view.open,
    answered: view.answered,
    consumed: view.consumed,
    counts: {
      open: view.open.length,
      answered: view.answered.length,
      consumed: view.consumed.length,
    },
  }
}

// Acción pura (sin process.exit) para tests y para el leader por código.
export async function questionsAction(action = 'list', id = null, options = {}, cwd = process.cwd()) {
  const ticket = await resolveTicket(options.ticket ?? null, cwd)

  if (action === 'list') {
    const view = await collectQuestions(ticket, cwd)
    return { ticket, ...publicView(view) }
  }

  if (action === 'ask') {
    const question = String(options.question ?? '').trim()
    if (!question) throw new Error('falta --question')
    const result = await askQuestion(ticket, {
      question,
      owner: options.owner ?? 'human',
      impact: options.impact ?? 'conditions_result',
      source: options.source ?? 'leader',
      artifact: options.artifact ?? null,
      asked_by: options.by ?? 'leader',
    }, cwd)
    return { ticket, question: result.question, created: result.created }
  }

  if (action === 'answer') {
    if (!id) throw new Error('falta el id de la pregunta')
    const answer = String(options.answer ?? '').trim()
    if (!answer) throw new Error('falta --answer')
    const result = await answerQuestion(ticket, id, answer, { by: options.by ?? 'human' }, cwd)
    return { ticket, question: result.question, changed: result.changed }
  }

  if (action === 'consume') {
    if (options.allAnswered === true) {
      const result = await consumeAnsweredQuestions(ticket, { by: options.by ?? 'leader' }, cwd)
      return { ticket, questions: result.questions, changed: result.changed }
    }
    if (!id) throw new Error('falta el id o --all-answered')
    const result = await consumeQuestion(ticket, id, { by: options.by ?? 'leader' }, cwd)
    return { ticket, question: result.question, changed: result.changed }
  }

  throw new Error(`acción desconocida: ${action}. Usa list|ask|answer|consume.`)
}

function printQuestion(question) {
  const where = question.artifact ? ` [${question.source}]` : ''
  const answer = question.answer ? ` -> ${question.answer}` : ''
  return `- ${question.id ?? '(sin id)'} · ${question.impact ?? 'info'} · ${question.question}${where}${answer}`
}

export async function questionsCommand(action = 'list', id = null, options = {}) {
  try {
    const cwd = process.cwd()
    const result = await questionsAction(action, id, options, cwd)
    if (options.json) {
      console.log(JSON.stringify({ ok: true, command: 'questions', action, data: result }, null, 2))
      return
    }

    if (action === 'list') {
      console.log(chalk.cyan(`\n── Preguntas: ${result.ticket} ──\n`))
      console.log(`  Abiertas: ${result.counts.open} · respondidas: ${result.counts.answered} · consumidas: ${result.counts.consumed}`)
      if (result.open.length > 0) {
        console.log(chalk.yellow('\n  Abiertas:'))
        for (const question of result.open.slice(0, 20)) console.log(`    ${printQuestion(question)}`)
      }
      if (result.answered.length > 0) {
        console.log(chalk.green('\n  Respondidas (pendientes de consumir):'))
        for (const question of result.answered.slice(0, 20)) console.log(`    ${printQuestion(question)}`)
      }
      console.log()
      return
    }

    if (action === 'ask') {
      console.log(chalk.cyan(
        `\n  ${result.created ? 'Pregunta creada' : 'Pregunta existente'}: ${result.question.id}\n`
      ))
      console.log(`  ${result.question.question}\n`)
      return
    }

    if (action === 'answer') {
      if (result.changed) {
        console.log(chalk.green(`\n  Respuesta registrada para ${result.question.id}\n`))
      } else {
        console.log(chalk.yellow(
          `\n  La pregunta ${result.question?.id ?? id} ya estaba respondida; no se cambió.\n`
        ))
      }
      return
    }

    if (action === 'consume') {
      const count = Array.isArray(result.questions) ? result.questions.length : (result.changed ? 1 : 0)
      if (result.changed) {
        console.log(chalk.green(`\n  ${count} pregunta(s) consumida(s).\n`))
      } else if (result.question) {
        console.log(chalk.yellow(
          `\n  La pregunta ${result.question.id} no estaba respondida (status=${result.question.status}); no se consumió.\n`
        ))
      } else {
        console.log(chalk.yellow('\n  No había respuestas pendientes de consumir.\n'))
      }
    }
  } catch (err) {
    console.log(chalk.red(`\n✗ harness questions falló: ${err.message}\n`))
    process.exit(1)
  }
}
