import { writeCurrent, appendHistory, SESSION_BEHAVIOR } from '../state/progress.js'
import { updateTicketState } from '../state/ticketState.js'
import { detectTaskType } from '../jira/labels.js'
import { extractAdfText } from '../jira/adf.js'
import chalk from 'chalk'


// ─── Discovery depth by ticket type ──────────────────────────────────────────

export const DISCOVERY_DEPTH = {
  epic: {
    noChildren:    { mode: 'planning', outputs: ['integration_analysis', 'proposed_stories'] },
    withChildren:  { mode: 'coordination', outputs: ['hierarchy_tree', 'dependency_map', 'next_recommended'] },
  },
  story: {
    sections: ['files_impacted', 'functions_impacted', 'tests_impacted', 'graphify_context', 'arch_impact'],
  },
  bug: {
    sections: ['stack_trace_analysis', 'environment', 'minimal_reproduction', 'red_test', 'regression_check'],
    readOnly: false,
  },
  task: {
    dev: {
      sections: ['affected_node', 'architecture_context', 'do_not_rewrite', 'test_strategy'],
    },
    design: {
      sections: ['visual_components', 'design_specs', 'assets_affected', 'tokens', 'figma_links'],
    },
    spike: {
      sections: ['research_scope', 'findings', 'risks', 'recommendation', 'effort_estimate'],
      readOnly: true,
    },
  },
}

// ─── Build discovery instructions ────────────────────────────────────────────

export function buildDiscoveryInstructions(ticket, hasChildren, versionTargets = []) {
  const typeName = ticket.fields?.issuetype?.name?.toLowerCase() ?? ''
  const labels = ticket.fields?.labels ?? []
  const taskType = detectTaskType(labels)
  const ticketId = ticket.key

  let depth
  let mode = 'standard'

  if (typeName.includes('epic')) {
    depth = hasChildren ? DISCOVERY_DEPTH.epic.withChildren : DISCOVERY_DEPTH.epic.noChildren
    mode = depth.mode
  } else if (typeName.includes('story') || typeName.includes('user story')) {
    depth = DISCOVERY_DEPTH.story
  } else if (typeName.includes('bug')) {
    depth = DISCOVERY_DEPTH.bug
  } else {
    depth = DISCOVERY_DEPTH.task[taskType] ?? DISCOVERY_DEPTH.task.dev
  }

  const isReadOnly = depth.readOnly ?? false
  const sections = depth.sections ?? depth.outputs ?? []
  const description = extractAdfText(ticket.fields?.description ?? '')

  const instructions = `# Discovery Instructions: ${ticketId}

## Ticket
- **ID:** ${ticketId}
- **Type:** ${ticket.fields?.issuetype?.name}
- **Title:** ${ticket.fields?.summary}
- **Mode:** ${mode}
- **Read-only:** ${isReadOnly}

## Ticket Description

${description || '_Sin descripción en Jira._'}

## Required Sections
Produce the following sections in \`progress/<ticketId>/discovery.md\`:

${sections.map((s, i) => `${i + 1}. **${s.replace(/_/g, ' ')}**`).join('\n')}

## Architecture Impact
Always evaluate: does this ticket require changes to \`docs/architecture.md\`?
- New external integration not documented?
- Change in module interfaces?
- New pattern not currently documented?
- New layer or service to the system?

Set \`arch_impact: true\` in your output if any signal is detected.

## Output Format
Write to: \`progress/<ticketId>/discovery.md\`

## Version targets válidos
${versionTargets.length > 0
  ? versionTargets.map(target => `- ${target}`).join('\n')
  : '- repo-release (default)'}
Usa solo estos targets en \`version_decisions[].target\`. No inventes otros.

Also write a JSON summary to: \`progress/<ticketId>/discovery.json\` with:
\`\`\`json
{
  "feature": "${ticketId}",
  "arch_impact": false,
  "arch_signals": [],
  "new_integrations_detected": [],
  "tickets_to_create": [],
  "fields": [],
  "functions": [],
  "contracts": [],
  "behavior": [
    {
      "id": "B1",
      "statement": "<regla de comportamiento verificable>",
      "requirements": ["R1.1"],
      "verification": "<cómo se comprueba>",
      "source": "<archivo/doc/ticket que respalda la métrica>",
      "measured_at": "YYYY-MM-DD"
    }
  ],
  "tasks": []
}
\`\`\`

Incluye siempre \`fields\`, \`functions\`, \`contracts\`, \`behavior\` y \`tasks\`.
Usa arrays vacíos solo si el ticket realmente no tiene ese aspecto: el CLI
distingue "no aplica" de "el agente lo olvidó".

If the ticket requires external services not in \`mcp.config.json\` (e.g. Stripe, SendGrid, Supabase, n8n),
add them to \`new_integrations_detected\`:
\`\`\`json
{ "system": "stripe", "reason": "payment flow requires Stripe API" }
\`\`\`

If implementation requires creating additional tickets (sub-tasks, bugs, derived stories),
add them to \`tickets_to_create\`:
\`\`\`json
{ \"type\": \"Sub-task|Bug|Story\", \"summary\": \"...\", \"description\": \"...\", \"labels\": [\"harness:ready\", \"harness:dev\"], \"parent\": \"${ticketId}\" }
\`\`\`

${isReadOnly ? '## ⚠ READ-ONLY MODE\nDo NOT modify any source files. Only produce documentation.' : ''}
`

  return { instructions, mode, isReadOnly, sections, taskType }
}

// ─── Write discovery instructions for agent ───────────────────────────────────

export async function runDiscovery(ticket, hasChildren, cwd = process.cwd(), versionTargets = []) {
  const { instructions, mode, isReadOnly, sections, taskType } =
    buildDiscoveryInstructions(ticket, hasChildren, versionTargets)

  const ticketId = ticket.key
  const { buildMcpCatalogHandoffNote } = await import('../state/mcpHandoff.js')
  const mcpNote = await buildMcpCatalogHandoffNote(ticketId, cwd).catch(() => '')
  const content = SESSION_BEHAVIOR +
    `# Current Task: Discovery\n\n**Ticket:** ${ticketId}\n**Mode:** ${mode}\n\n` +
    (mcpNote ? `${mcpNote}\n` : '') +
    instructions

  await writeCurrent(content, cwd)
  // Metadata estructurada del modo: el validador de specs no infiere el modo
  // read-only/spike desde texto libre.
  await updateTicketState(ticketId, {
    discovery: { mode, read_only: isReadOnly, task_type: taskType },
  }, cwd).catch(() => {})
  await appendHistory(`Discovery started for ${ticketId} (mode: ${mode}, type: ${taskType})`, cwd)

  console.log(chalk.cyan(`\n→ Discovery instructions written for ${ticketId}`))
  console.log(chalk.gray(`  Mode: ${mode} | Sections: ${sections.length} | Read-only: ${isReadOnly}`))
  console.log(chalk.yellow('\n  Run the Discovery agent in your IDE, then return here.\n'))

  return { mode, isReadOnly, sections, taskType }
}