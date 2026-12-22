import inquirer from 'inquirer'
import chalk from 'chalk'
import fsExtra from 'fs-extra'
const { pathExists, readFile } = fsExtra
import * as jira from '../jira/client.js'
import { HARNESS_LABELS } from '../jira/labels.js'
import { appendHistory } from '../state/progress.js'
import { askChoice, hasInteractiveTTY, isNonInteractive, readDecision, InteractiveRequiredError } from '../cli/prompt.js'

// ─── Planning mode wizard ─────────────────────────────────────────────────────

export async function runPlanningMode(ticket, proposalsPath, cwd = process.cwd(), options = {}) {
  const ticketId = ticket.key

  console.log(chalk.cyan(`\n📋 Planning Mode: ${ticketId} has no children yet.\n`))

  // En modo no interactivo el default seguro es M (manual): no crea tickets
  // en Jira sin una decisión explícita.
  const mode = await askChoice('planning', {
    message: `How would you like to define the children of ${ticketId}?`,
    choices: [
      { name: '[A] Agent proposes full decomposition', value: 'A' },
      { name: '[M] I will create tickets manually in Jira', value: 'M' },
      { name: '[H] Hybrid: agent proposes, I decide which to create', value: 'H' },
    ],
    options,
    flag: '--planning <A|M|H>',
    checkpoint: {
      artifact: `progress/${ticketId}/proposals.md`,
      summary: `Epic ${ticketId} sin hijos; define cómo crear los hijos.`,
    },
  })

  if (mode === 'M') {
    return await manualMode(ticketId, cwd)
  }

  // Agent proposes (A or H)
  const proposals = await waitForProposals(ticketId, proposalsPath, cwd)

  if (mode === 'A') {
    return await createAll(proposals, ticketId, ticket, cwd)
  }

  return await hybridMode(proposals, ticketId, ticket, cwd, options)
}

// ─── Manual mode ─────────────────────────────────────────────────────────────

async function manualMode(ticketId, cwd) {
  console.log(chalk.yellow('\n→ Manual mode selected.\n'))
  console.log('Create your child tickets in Jira with label ' + chalk.cyan('harness:ready'))
  console.log('Then run: ' + chalk.cyan(`harness scan ${ticketId}`))
  console.log('to incorporate them into the harness.\n')
  await appendHistory(`Planning mode [M]: manual ticket creation for ${ticketId}`, cwd)
  return { created: [], mode: 'manual' }
}

// ─── Wait for agent proposals ─────────────────────────────────────────────────

async function waitForProposals(ticketId, proposalsPath, cwd) {
  if (await pathExists(proposalsPath)) {
    const content = await readFile(proposalsPath, 'utf8')
    return parseProposals(content)
  }

  console.log(chalk.cyan(`\n→ Pide al agente que descomponga ${ticketId} y escriba las propuestas.`))
  console.log(chalk.cyan(`  Expected file: progress/${ticketId}/proposals.md`))
  console.log(chalk.cyan(`  Formato por propuesta (una línea por ticket):`))
  console.log(chalk.cyan(`    ## [Story] <título>   (etiquetas: Story|Bug|Spike|Design|Dev)`))
  console.log(chalk.cyan(`  Luego corre: harness start ${ticketId}\n`))
  process.exit(0)
}

// ─── Parse proposals from markdown ───────────────────────────────────────────

function parseProposals(content) {
  const lines = content.split('\n')
  const proposals = []

  for (const line of lines) {
    const match = line.match(/^#+\s+(\[.+?\])\s+(.+)$/)
    if (match) {
      proposals.push({
        id: proposals.length + 1,
        typeLabel: match[1],
        title: match[2],
        harnessLabel: detectHarnessLabel(match[1]),
        description: '',
      })
    }
  }

  return proposals
}

function detectHarnessLabel(typeLabel) {
  const lower = typeLabel.toLowerCase()
  if (lower.includes('design')) return HARNESS_LABELS.DESIGN
  if (lower.includes('spike'))  return HARNESS_LABELS.SPIKE
  return HARNESS_LABELS.DEV
}

// ─── Create all proposed tickets ─────────────────────────────────────────────

async function createAll(proposals, parentId, parentTicket, cwd) {
  const projectKey = parentId.split('-')[0]
  const created = []

  for (const proposal of proposals) {
    const issue = await createProposalTicket(proposal, parentId, projectKey, parentTicket)
    created.push(issue)
    console.log(chalk.green(`  ✓ Created ${issue.key}: ${proposal.title}`))
  }

  await appendHistory(
    `Planning mode [A]: created ${created.length} tickets under ${parentId}`,
    cwd
  )
  return { created, mode: 'agent' }
}

// ─── Hybrid mode ─────────────────────────────────────────────────────────────

async function hybridMode(proposals, parentId, parentTicket, cwd, options = {}) {
  const projectKey = parentId.split('-')[0]

  const choices = proposals.map(p => ({
    name: `${p.typeLabel} ${p.title}`,
    value: p.id,
    checked: true,
  }))

  const proposalsDecision = readDecision('proposals', options)
  let selected
  if (proposalsDecision.found) {
    selected = String(proposalsDecision.value)
      .split(',')
      .map(s => Number(s.trim()))
      .filter(n => Number.isInteger(n))
  } else if (isNonInteractive(options)) {
    console.log(chalk.cyan(`\n  Selecciona propuestas: harness start ${parentId} --planning H --proposals 1,2\n`))
    process.exit(0)
  } else {
    if (!hasInteractiveTTY()) {
      throw new InteractiveRequiredError(
        '--proposals 1,2',
        'Seleccionar propuestas en modo híbrido',
        {
          choices: choices.map(choice => ({ value: choice.value, label: choice.name })),
          kind: 'choice',
          checkpoint: {
            decision: 'proposals',
            artifact: `progress/${parentId}/proposals.md`,
            summary: `${proposals.length} propuesta(s) para ${parentId}.`,
          },
        }
      )
    }
    const answer = await inquirer.prompt([{
      type: 'checkbox',
      name: 'selected',
      message: 'Select which tickets to create in Jira:',
      choices,
    }])
    selected = answer.selected
  }

  const toCreate = proposals.filter(p => selected.includes(p.id))
  const created = []

  for (const proposal of toCreate) {
    const issue = await createProposalTicket(proposal, parentId, projectKey, parentTicket)
    created.push(issue)
    console.log(chalk.green(`  ✓ Created ${issue.key}: ${proposal.title}`))
  }

  const skipped = proposals.length - toCreate.length
  if (skipped > 0) {
    console.log(chalk.yellow(`\n  ${skipped} ticket(s) skipped — create them manually in Jira`))
    console.log(chalk.yellow(`  Run: harness scan ${parentId} when ready\n`))
  }

  await appendHistory(
    `Planning mode [H]: created ${created.length}/${proposals.length} tickets under ${parentId}`,
    cwd
  )
  return { created, mode: 'hybrid' }
}

// ─── Create a single proposed ticket in Jira ─────────────────────────────────

async function createProposalTicket(proposal, parentId, projectKey, parentTicket) {
  const issueType = detectIssueType(proposal.typeLabel, parentTicket)
  return jira.createIssue({
    project: { key: projectKey },
    issuetype: { name: issueType },
    summary: proposal.title,
    description: proposal.description || undefined,
    labels: ['harness:ready', proposal.harnessLabel],
    parent: { key: parentId },
  })
}

function detectIssueType(typeLabel, parentTicket) {
  const lower = typeLabel.toLowerCase()
  const parentType = parentTicket.fields?.issuetype?.name?.toLowerCase() ?? ''
  const parentIsStory = parentType.includes('story')

  if (lower.includes('story') || lower.includes('us'))     return 'Story'
  if (lower.includes('bug'))                               return 'Bug'
  if (lower.includes('spike'))                             return parentIsStory ? 'Sub-task' : 'Task'
  if (lower.includes('design'))                            return parentIsStory ? 'Sub-task' : 'Task'
  if (lower.includes('dev') || lower.includes('task'))     return parentIsStory ? 'Sub-task' : 'Task'
  if (parentType.includes('epic'))                         return 'Story'
  return parentIsStory ? 'Sub-task' : 'Task'
}
